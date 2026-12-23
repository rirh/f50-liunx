import { useMemo, useState } from "react";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { errorMessage } from "@/lib/format";
import type { JobStatus } from "@/lib/jobs";
import { ApiError } from "@/lib/ubus";
import {
  getCardSummary,
  simKeys,
  startSmsWindow,
} from "@/views/cellular/sim/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { sendSms, smsKeys } from "../api";
import { NUMBER_RE, smsTextProblem } from "../lib/encoding";
import { useConversations } from "../queries";
import type { SendResult } from "../types";

const schema = (callingCode: string) =>
  z.object({
    number: z
      .string()
      .trim()
      .transform((number) =>
        number && !number.startsWith("+") ? callingCode + number : number,
      )
      .pipe(z.string().regex(NUMBER_RE, t("sms.form.numberInvalid"))),
    text: z.string().superRefine((v, ctx) => {
      const p = smsTextProblem(v);
      if (p) ctx.addIssue({ code: "custom", message: p });
    }),
  });
export type SendValues = z.infer<ReturnType<typeof schema>>;

/**
 * The send form both the composer and the new-message dialog use: validation as f50d checks it, the send job's
 * id while it runs, f50d's field errors on their fields. Automatically wraps sends in a fast temporary 4G window
 * when the active SIM does not support 5G SA SMS.
 */
export function useSendForm(
  number: string,
  onSent?: (number: string) => void,
  callingCode = "",
) {
  const qc = useQueryClient();
  const conversations = useConversations();
  const cardSummary = useQuery({
    queryKey: simKeys.cardSummary,
    queryFn: getCardSummary,
    staleTime: 30_000,
    retry: false,
  });
  const form = useForm<SendValues>({
    resolver: zodResolver(useMemo(() => schema(callingCode), [callingCode])),
    defaultValues: { number, text: "" },
  });
  const [job, setJob] = useState<{ id: string; number: string } | null>(null);
  const [running, setRunning] = useState(false);

  const transport = conversations.data?.pages[0]?.transport;
  const needs4gWindow =
    cardSummary.data?.sa_sms_supported === false || transport?.ready === false;

  const send = useMutation({
    mutationFn: (v: SendValues) =>
      needs4gWindow
        ? startSmsWindow({
            number: v.number.trim(),
            code: v.text,
            wait_reply: false,
            hold_seconds: 15,
          })
        : sendSms(v.number.trim(), v.text),
    onSuccess: (r, v) => {
      setJob({ id: r.job, number: v.number.trim() });
      setRunning(true);
    },
    onError: (e) => {
      if (
        e instanceof ApiError &&
        (e.field === "number" || e.field === "text")
      ) {
        form.setError(e.field, { message: errorMessage(e) });
      } else toast.error(errorMessage(e));
    },
  });

  const onJobDone = (j: JobStatus) => {
    setRunning(false);
    void qc.invalidateQueries({ queryKey: smsKeys.all });
    if (j.state === "done") {
      const r = j.result as SendResult | undefined;
      toast.success(
        r && r.parts > 1
          ? t("sms.toast.sentParts", { count: r.parts })
          : t("sms.toast.sent"),
      );
      form.reset({ number: form.getValues("number"), text: "" });
      setJob(null);
      if (job) onSent?.(job.number);
    } else {
      toast.error(j.error?.message ?? t("sms.toast.sendFailed"));
    }
  };

  return {
    form,
    submit: form.handleSubmit((v) => send.mutate(v)),
    pending: send.isPending || running,
    job,
    running,
    onJobDone,
    dismissJob: () => setJob(null),
  };
}
