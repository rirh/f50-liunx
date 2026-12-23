import { JobProgress } from "@/components/f50/job-progress";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { errorMessage, formatTime } from "@/lib/format";
import { startSmsWindow } from "@/views/cellular/sim/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { InfoIcon, RadioIcon, TriangleAlertIcon } from "lucide-react";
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

export function TransportAlert({
  transport,
}: {
  transport: SmsTransport | null | undefined;
}) {
  const qc = useQueryClient();
  const now = useMinuteTick();
  const [windowJobId, setWindowJobId] = useAtom(smsWindowJobIdAtom);
  const runWindow = useMutation({
    mutationFn: () => startSmsWindow({ hold_seconds: 60 }),
    onSuccess: (res) => {
      setWindowJobId(res.job);
      toast.success(t("sms.transport.temp4gStarted"));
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
  const down = Boolean(transport && !legacy && !stale && transport.ready === false);
  const showAlert = Boolean(transport && (legacy || stale || transport.ready !== true));
  if (!showAlert && !windowJobId) {
    return null;
  }
  let title = t("sms.transport.uncertain");
  if (stale) title = t("sms.transport.stale");
  else if (legacy) title = t("sms.transport.legacy");
  else if (down) title = t("sms.transport.title");
  else if (transport?.ready) title = t("sms.transport.available");

  const Icon = down ? TriangleAlertIcon : InfoIcon;
  return (
    <div className="mx-3 mt-2.5 mb-1 flex flex-col gap-2">
      {showAlert && transport && (
        <Alert variant={down ? "destructive" : "default"} role="status">
          <Icon />
          <AlertTitle className="flex flex-wrap items-center justify-between gap-2">
            <span>{title}</span>
            {down && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={runWindow.isPending}
                onClick={() => runWindow.mutate()}
              >
                <RadioIcon data-icon="inline-start" />
                {t("sms.transport.temp4gBtn")}
              </Button>
            )}
          </AlertTitle>
          <AlertDescription>
            <details>
              <summary className="cursor-pointer text-xs">
                {t("sms.transport.sample", { time: formatTime(transport.at) })}
              </summary>
              <div className="mt-1 text-xs">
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
                <div className="text-xs">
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
            </details>
          </AlertDescription>
        </Alert>
      )}
      {windowJobId && (
        <JobProgress
          id={windowJobId}
          title={t("sms.transport.temp4gTitle")}
          onDone={(job) => {
            if (job.state === "done") {
              toast.success(t("sms.transport.temp4gDone"));
            }
            void qc.invalidateQueries({ queryKey: smsKeys.all });
          }}
        />
      )}
    </div>
  );
}
