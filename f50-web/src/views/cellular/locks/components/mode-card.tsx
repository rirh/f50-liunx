import { useState } from "react";
import { KvList } from "@/components/f50/kv-list";
import { PendingButton } from "@/components/f50/pending-button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { usePoll } from "@/hooks/use-live";
import { t } from "@/i18n";
import { reportFormError } from "@/lib/form-error";
import { useQuery } from "@tanstack/react-query";
import { formatAgeMs } from "../../shared/format";
import { getStatus, signalKeys } from "../../signal/api";
import { RAT_LABEL } from "../../signal/labels";
import type { ModeLabel } from "../types";
import { type OnJob, useLockSet } from "../use-lock-set";
import { MODES } from "../values";

export function ModeCard({
  current,
  requested,
  endc,
  disabled,
  onJob,
}: {
  current: ModeLabel | null;
  requested?: ModeLabel | null;
  endc: boolean | null;
  disabled: boolean;
  onJob: OnJob;
}) {
  const [mode, setMode] = useState<ModeLabel | null>(requested ?? current);
  const set = useLockSet(onJob);
  const { data: status } = useQuery({
    queryKey: signalKeys.status,
    queryFn: getStatus,
    refetchInterval: usePoll(5000, "modem"),
  });
  const label = (m: ModeLabel) => {
    const k = MODES.find((x) => x.value === m)?.label;
    return k ? t(k) : m;
  };
  const hint = MODES.find((m) => m.value === mode)?.hint;
  const rat = status?.registered && status.rat ? RAT_LABEL[status.rat] : null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("cellular.locks.mode.title")}</CardTitle>
        <CardDescription>
          {t("cellular.locks.mode.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <KvList
          dense
          items={[
            {
              label: t("cellular.locks.mode.requested"),
              value: requested ? label(requested) : "—",
            },
            {
              label: t("cellular.locks.mode.readback"),
              value: current ? label(current) : "—",
            },
            {
              label: t("cellular.locks.mode.serving"),
              value: status?.restarting
                ? t("cellular.signal.status.restarting")
                : rat
                  ? `${rat} · ${formatAgeMs(status?.age_ms)}`
                  : "—",
            },
          ]}
        />
        <Field>
          <FieldLabel>{t("cellular.locks.mode.label")}</FieldLabel>
          <ToggleGroup
            type="single"
            variant="outline"
            className="flex-wrap"
            value={mode ?? ""}
            disabled={disabled || set.isPending}
            onValueChange={(v) => v && setMode(v as ModeLabel)}
          >
            {MODES.map((m) => (
              <ToggleGroupItem key={m.value} value={m.value}>
                {t(m.label)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <FieldDescription>{hint && t(hint)}</FieldDescription>
          {mode === "nsa" && endc !== true && (
            <FieldDescription>
              {endc === false
                ? t("cellular.locks.mode.endcDisabled")
                : t("cellular.locks.mode.endcUnknown")}
            </FieldDescription>
          )}
        </Field>
      </CardContent>
      <CardFooter>
        <PendingButton
          pending={set.isPending}
          disabled={
            disabled || !mode || (mode === current && (!requested || mode === requested))
          }
          onClick={() => {
            if (!mode) return;
            set.mutate(
              {
                kind: "mode",
                value: mode,
                title: t("cellular.locks.mode.job", { mode: label(mode) }),
              },
              { onError: (e) => reportFormError(e) },
            );
          }}
        >
          {t("common.action.apply")}
        </PendingButton>
      </CardFooter>
    </Card>
  );
}
