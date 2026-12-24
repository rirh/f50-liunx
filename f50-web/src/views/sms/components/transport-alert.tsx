import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { SweepShine } from "@/components/ui/sweep-shine";
import { toast } from "@/components/ui/toast";
import { useJob } from "@/hooks/use-job";
import { APPLE_EASE } from "@/hooks/use-motion";
import { t } from "@/i18n";
import { errorMessage, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { startSmsWindow } from "@/views/cellular/sim/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAtom } from "jotai";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  InfoIcon,
  Loader2Icon,
  RadioIcon,
  TriangleAlertIcon,
  XCircleIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { smsKeys } from "../api";
import { useMinuteTick } from "../lib/time";
import { smsWindowJobIdAtom } from "../store/sms";
import type { SmsTransport } from "../types";

const state = (v: boolean | null) =>
  v === null
    ? t("sms.transport.unknown")
    : v
      ? t("sms.transport.up")
      : t("sms.transport.down");

const nasState = (code: number | null | undefined) =>
  state(code === 2 ? true : code === 1 ? false : null);

function parseWindowStep(log: string | undefined, jobState: string | undefined): {
  label: string;
  progress: number;
} {
  if (jobState === "done") {
    return { label: t("sms.transport.temp4gStepDone"), progress: 100 };
  }
  if (jobState && jobState !== "running") {
    return { label: t("sms.transport.temp4gStepFailed"), progress: 100 };
  }
  const text = log ?? "";
  if (text.includes("restoring network mode")) {
    return { label: t("sms.transport.temp4gStepRestore"), progress: 85 };
  }
  if (text.includes("sending SMS")) {
    return { label: t("sms.transport.temp4gStepSend"), progress: 55 };
  }
  if (
    text.includes("polling") ||
    text.includes("4G LTE registered") ||
    text.includes("new SMS arrived")
  ) {
    return { label: t("sms.transport.temp4gStepPull"), progress: 55 };
  }
  return { label: t("sms.transport.temp4gStepSwitch"), progress: 22 };
}

export function TransportAlert({
  transport,
}: {
  transport: SmsTransport | null | undefined;
}) {
  const qc = useQueryClient();
  const now = useMinuteTick();
  const [windowJobId, setWindowJobId] = useAtom(smsWindowJobIdAtom);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const jobQuery = useJob(windowJobId, (job) => {
    if (job.state === "done") {
      toast.success(t("sms.transport.temp4gDone"));
    } else if (job.error?.message) {
      toast.error(job.error.message);
    }
    void qc.invalidateQueries({ queryKey: smsKeys.all });
  });

  const job = jobQuery.data;
  const jobFinished = Boolean(windowJobId && job && job.state !== "running");

  useEffect(() => {
    if (!jobFinished) return;
    const timer = setTimeout(() => setWindowJobId(null), 1800);
    return () => clearTimeout(timer);
  }, [jobFinished, setWindowJobId]);

  const runWindow = useMutation({
    mutationFn: () => startSmsWindow({ hold_seconds: 18 }),
    onSuccess: (res) => {
      setWindowJobId(res.job);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (transport === undefined && !windowJobId) return null;
  if (!transport && !windowJobId) {
    return (
      <p className="mx-3 mb-2 text-xs text-muted-foreground" role="status">
        {t("sms.transport.pending")}
      </p>
    );
  }

  const legacy = transport ? transport.ims_reg === undefined : false;
  const stale = transport ? transport.at < now.getTime() / 1000 - 180 : false;
  const down = Boolean(
    transport && !legacy && !stale && transport.ready === false,
  );
  const showAlert = Boolean(
    transport && (legacy || stale || transport.ready !== true),
  );
  if (!showAlert && !windowJobId) return null;

  let title = t("sms.transport.uncertain");
  if (stale) title = t("sms.transport.stale");
  else if (legacy) title = t("sms.transport.legacy");
  else if (down) title = t("sms.transport.title");
  else if (transport?.ready) title = t("sms.transport.available");

  const running = Boolean(windowJobId);
  const step = parseWindowStep(job?.log, job?.state);
  const failed = Boolean(job && job.state !== "running" && job.state !== "done");
  const done = job?.state === "done";

  return (
    <div className="mx-3 mt-2 mb-1">
      <AnimatePresence mode="wait" initial={false}>
        {running ? (
          <motion.div
            key="window-progress"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.22, ease: APPLE_EASE }}
            role="status"
            className={cn(
              "relative overflow-hidden rounded-xl border px-3.5 py-2 text-xs",
              failed
                ? "border-destructive/30 bg-destructive/5 text-destructive"
                : done
                  ? "border-emerald-500/30 bg-emerald-500/8 text-emerald-700 dark:text-emerald-300"
                  : "border-primary/20 bg-primary/[0.06] text-foreground",
            )}
          >
            <div className="flex items-center gap-2.5">
              {failed ? (
                <XCircleIcon className="size-4 shrink-0 text-destructive" />
              ) : done ? (
                <CheckCircle2Icon className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <Loader2Icon className="size-4 shrink-0 animate-spin text-primary" />
              )}
              <span className="min-w-0 flex-1 truncate font-medium">
                {!done && !failed ? (
                  <SweepShine>{step.label}</SweepShine>
                ) : (
                  step.label
                )}
              </span>
              {job?.error?.message && (
                <span className="truncate text-[11px] opacity-80">
                  {job.error.message}
                </span>
              )}
            </div>
            <div className="absolute inset-x-0 bottom-0 h-[2px] bg-foreground/[0.06]">
              <motion.div
                className={cn(
                  "h-full",
                  failed
                    ? "bg-destructive"
                    : done
                      ? "bg-emerald-500"
                      : "bg-primary",
                )}
                initial={{ width: "8%" }}
                animate={{ width: `${step.progress}%` }}
                transition={{ duration: 0.5, ease: APPLE_EASE }}
              />
            </div>
          </motion.div>
        ) : (
          showAlert &&
          transport && (
            <motion.div
              key="transport-banner"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.22, ease: APPLE_EASE }}
              role="status"
              className={cn(
                "rounded-xl border px-3.5 py-2 text-xs",
                down
                  ? "border-amber-500/25 bg-amber-500/[0.07] text-amber-950 dark:text-amber-200"
                  : "border-border/70 bg-muted/50 text-muted-foreground",
              )}
            >
              <div className="flex flex-wrap items-center gap-2">
                {down ? (
                  <TriangleAlertIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                ) : (
                  <InfoIcon className="size-3.5 shrink-0" />
                )}
                <span className="font-medium">{title}</span>
                <button
                  type="button"
                  onClick={() => setDetailsOpen((v) => !v)}
                  className="inline-flex items-center gap-0.5 text-[11px] opacity-70 transition-opacity hover:opacity-100"
                >
                  <span>
                    {t("sms.transport.sample", {
                      time: formatTime(transport.at),
                    })}
                  </span>
                  <ChevronDownIcon
                    className={cn(
                      "size-3 transition-transform",
                      detailsOpen && "rotate-180",
                    )}
                  />
                </button>
                <span className="ml-auto" />
                {down && (
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    className="h-6 rounded-lg px-2.5 text-xs"
                    disabled={runWindow.isPending}
                    onClick={() => runWindow.mutate()}
                  >
                    <RadioIcon data-icon="inline-start" className="size-3" />
                    {t("sms.transport.temp4gBtn")}
                  </Button>
                )}
              </div>
              {detailsOpen && (
                <div className="mt-1.5 space-y-0.5 border-t border-current/10 pt-1.5 text-[11px] opacity-80">
                  <div>
                    {legacy
                      ? t("sms.transport.legacyDetail", {
                          ims: state(transport.ims),
                          cs: state(transport.cs),
                          nas: state(transport.nas),
                        })
                      : t("sms.transport.description", {
                          ims: state(transport.ims),
                          cs: state(transport.cs),
                          nas: state(transport.nas),
                        })}
                  </div>
                  {!legacy && (
                    <div>
                      {t("sms.transport.readings", {
                        reg: transport.ims_reg ?? "—",
                        mask:
                          transport.ims_ext == null
                            ? "—"
                            : `0x${transport.ims_ext.toString(16)}`,
                        cs: transport.cs_stat ?? "—",
                        available: nasState(transport.nas_available),
                        allowed: nasState(transport.nas_allowed),
                      })}
                    </div>
                  )}
                </div>
              )}
            </motion.div>
          )
        )}
      </AnimatePresence>
    </div>
  );
}
