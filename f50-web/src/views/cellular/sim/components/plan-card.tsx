import { useState } from "react";
import { ConfirmButton } from "@/components/f50/confirm-button";
import { FormDialog } from "@/components/f50/form-dialog";
import { Group, Row } from "@/components/f50/grouped-list";
import { JobProgress } from "@/components/f50/job-progress";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { t, type Key } from "@/i18n";
import { errorMessage, formatTime } from "@/lib/format";
import { listConversations } from "@/views/sms/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FileSearchIcon,
  MessageSquareTextIcon,
  RadioIcon,
  SendIcon,
  SparklesIcon,
  TriangleAlertIcon,
} from "lucide-react";
import {
  parseCardFromSms,
  queryCardPlan,
  sendCardCommand,
  setCardProfile,
  simKeys,
  startSmsWindow,
} from "../api";
import { commandsForCard, type QuickSmsCommand } from "../presets";
import type { CardProfile, SimCardDetails } from "../types";

const CYCLE_KEY: Record<string, Key> = {
  none: "cellular.sim.card.cycles.none",
  monthly: "cellular.sim.card.cycles.monthly",
  quarterly: "cellular.sim.card.cycles.quarterly",
  halfyearly: "cellular.sim.card.cycles.halfyearly",
  yearly: "cellular.sim.card.cycles.yearly",
  custom: "cellular.sim.card.cycles.custom",
};

export function PlanCard({ card }: { card: SimCardDetails }) {
  const qc = useQueryClient();
  const [queryOpen, setQueryOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [replyExpanded, setReplyExpanded] = useState(false);
  const [windowJobId, setWindowJobId] = useState<string | null>(null);

  const defaultQueryNum =
    card.profile.plan_sms_number || card.carrier.plan_sms_number || "";
  const defaultQueryCode =
    card.profile.plan_sms_code || card.carrier.plan_sms_code || "";
  const [qNum, setQNum] = useState(defaultQueryNum);
  const [qCode, setQCode] = useState(defaultQueryCode);
  const [cNum, setCNum] = useState(defaultQueryNum);
  const [cCode, setCCode] = useState("");

  const smsHead = useQuery({
    queryKey: ["cellular", "sms-transport"],
    queryFn: () => listConversations(1, 1),
    refetchInterval: 15_000,
  });
  const noSmsPath = smsHead.data?.transport?.ready === false;

  const updateCache = (next: SimCardDetails) => {
    qc.setQueryData(simKeys.card, next);
    void qc.invalidateQueries({ queryKey: simKeys.cardSummary });
  };

  const askPlan = useMutation({
    mutationFn: queryCardPlan,
    onSuccess: (next) => {
      updateCache(next);
      setQueryOpen(false);
      toast.success(t("cellular.sim.card.queryPlanSent"));
    },
    onError: (e) =>
      toast.error(t("cellular.sim.card.sendFailed"), {
        description: errorMessage(e),
      }),
  });

  const runCmd = useMutation({
    mutationFn: sendCardCommand,
    onSuccess: (next, vars) => {
      updateCache(next);
      setCmdOpen(false);
      setCCode("");
      toast.success(
        t("cellular.sim.card.cmdSent", {
          code: vars.code,
          number: vars.number,
        }),
      );
    },
    onError: (e) =>
      toast.error(t("cellular.sim.card.sendFailed"), {
        description: errorMessage(e),
      }),
  });

  const runWindow = useMutation({
    mutationFn: startSmsWindow,
    onSuccess: (res) => {
      setWindowJobId(res.job);
      setQueryOpen(false);
      toast.success(t("cellular.sim.card.saWindowStarted"));
    },
    onError: (e) =>
      toast.error(t("cellular.sim.card.sendFailed"), {
        description: errorMessage(e),
      }),
  });

  const syncDetected = useMutation({
    mutationFn: (patch: Partial<CardProfile>) =>
      setCardProfile({ card_key: card.card_key, ...patch }),
    onSuccess: (next) => {
      updateCache(next);
      toast.success(t("cellular.sim.card.syncedToProfile"));
    },
    onError: (e) =>
      toast.error(t("cellular.sim.card.syncFailed"), {
        description: errorMessage(e),
      }),
  });

  const parseSms = useMutation({
    mutationFn: parseCardFromSms,
    onSuccess: (next) => {
      updateCache(next);
      toast.success(t("cellular.sim.card.parseSmsDone"));
    },
    onError: (e) =>
      toast.error(t("cellular.sim.card.syncFailed"), {
        description: errorMessage(e),
      }),
  });

  const p = card.profile;
  const planReply = card.plan.reply;
  const baseCommands = commandsForCard(p.preset, card.carrier.code);
  const commands: QuickSmsCommand[] = [...baseCommands];
  for (const dc of planReply?.detected_commands ?? []) {
    if (
      !commands.some((c) => c.number === dc.number && c.code === dc.code)
    ) {
      commands.push({
        id: `sms_${dc.number}_${dc.code}`,
        label: dc.label,
        number: dc.number,
        code: dc.code,
        sensitive: dc.sensitive ?? true,
      });
    }
  }
  const cycleDays = p.cycle_days ?? 0;
  const cycleText =
    p.billing_cycle === "custom_days" && cycleDays > 0
      ? t("cellular.sim.card.cycleDaysText", { days: cycleDays })
      : CYCLE_KEY[p.billing_cycle]
        ? t(CYCLE_KEY[p.billing_cycle])
        : p.billing_cycle || "—";

  const openQueryDialog = () => {
    setQNum(p.plan_sms_number || card.carrier.plan_sms_number || "");
    setQCode(p.plan_sms_code || card.carrier.plan_sms_code || "");
    setQueryOpen(true);
  };

  const openCmdDialog = () => {
    setCNum(
      p.plan_sms_number ||
        p.renew_sms_number ||
        card.carrier.plan_sms_number ||
        "",
    );
    setCCode("");
    setCmdOpen(true);
  };

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{t("cellular.sim.card.planTitle")}</CardTitle>
          <CardAction className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={parseSms.isPending}
              onClick={() => parseSms.mutate()}
            >
              <FileSearchIcon data-icon="inline-start" />
              {t("cellular.sim.card.parseSmsBtn")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={card.plan.pending}
              onClick={openQueryDialog}
            >
              <MessageSquareTextIcon data-icon="inline-start" />
              {card.plan.pending
                ? t("cellular.sim.card.waitingReply")
                : t("cellular.sim.card.queryPlanBtn")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={openCmdDialog}
            >
              <SendIcon data-icon="inline-start" />
              {t("cellular.sim.card.customCmdBtn")}
            </Button>
          </CardAction>
        </CardHeader>

        <CardContent className="flex flex-col gap-4">
          {noSmsPath && (
            <Alert variant="destructive">
              <TriangleAlertIcon />
              <AlertTitle>{t("cellular.sim.card.saNoSmsTitle")}</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>{t("cellular.sim.card.saNoSmsDesc")}</span>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={runWindow.isPending}
                    onClick={() => runWindow.mutate({ hold_seconds: 60 })}
                  >
                    <RadioIcon data-icon="inline-start" />
                    {t("cellular.sim.card.saReceiveBtn")}
                  </Button>
                  {defaultQueryNum && defaultQueryCode && (
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      disabled={runWindow.isPending}
                      onClick={() =>
                        runWindow.mutate({
                          number: defaultQueryNum,
                          code: defaultQueryCode,
                          label: t("cellular.sim.card.queryPlanBtn"),
                          hold_seconds: 75,
                        })
                      }
                    >
                      {t("cellular.sim.card.saQueryPlanBtn")}
                    </Button>
                  )}
                </div>
              </AlertDescription>
            </Alert>
          )}

          {windowJobId && (
            <JobProgress
              id={windowJobId}
              title={t("cellular.sim.card.saWindowJobTitle")}
              onDone={(job) => {
                if (job.state === "done") {
                  toast.success(t("cellular.sim.card.saWindowDone"));
                }
                void qc.invalidateQueries({ queryKey: simKeys.card });
                void qc.invalidateQueries({
                  queryKey: ["cellular", "sms-transport"],
                });
                void qc.invalidateQueries({ queryKey: ["sms"] });
              }}
            />
          )}

          <Group>
            <Row label={t("cellular.sim.card.planNameLabel")}>
              {p.plan_name || "—"}
            </Row>
            <Row label={t("cellular.sim.card.planPriceLabel")}>
              {p.plan_price || "—"}
            </Row>
            <Row label={t("cellular.sim.card.cycleLabel")}>{cycleText}</Row>
            <Row label={t("cellular.sim.card.activatedLabel")}>
              {p.activated_at || "—"}
            </Row>
            <Row label={t("cellular.sim.card.expiresLabel")}>
              {p.billing_cycle === "none"
                ? t("cellular.sim.card.cycles.none")
                : p.expires_at || "—"}
            </Row>
          </Group>

          {(planReply || card.plan.pending || card.plan.error) && (
            <div className="flex flex-col gap-2 rounded-xl bg-muted/60 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary">
                    {t("cellular.sim.card.latestPlanReply")}
                  </Badge>
                  {planReply?.detected_plan && (
                    <Badge variant="outline">{planReply.detected_plan}</Badge>
                  )}
                  {planReply?.detected_price && (
                    <Badge variant="outline">{planReply.detected_price}</Badge>
                  )}
                  {planReply?.detected_expires_at && (
                    <Badge variant="outline">
                      {planReply.detected_expires_at}
                    </Badge>
                  )}
                  {planReply?.detected_resources?.map((res) => (
                    <Badge key={res} variant="outline">
                      {res}
                    </Badge>
                  ))}
                  {planReply?.detected_renew_sms_code && (
                    <Badge variant="outline" className="font-mono">
                      {planReply.detected_renew_sms_code}
                    </Badge>
                  )}
                </div>
                {planReply && (
                  <span className="text-muted-foreground">
                    {formatTime(planReply.at)}
                  </span>
                )}
              </div>
              {card.plan.pending && (
                <p className="text-muted-foreground">
                  {t("cellular.sim.card.planPendingHint")}
                </p>
              )}
              {card.plan.error && (
                <p className="text-destructive">{card.plan.error}</p>
              )}
              {planReply?.text && (
                <p className="whitespace-pre-wrap leading-relaxed text-muted-foreground">
                  {replyExpanded || planReply.text.length <= 120
                    ? planReply.text
                    : `${planReply.text.slice(0, 120)}…`}
                </p>
              )}
              {(planReply?.text?.length ?? 0) > 120 ||
              planReply?.detected_plan ||
              planReply?.detected_price ||
              planReply?.detected_expires_at ||
              planReply?.detected_renew_sms_code ? (
                <div className="flex items-center justify-end gap-2">
                  {(planReply?.text?.length ?? 0) > 120 && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setReplyExpanded((v) => !v)}
                    >
                      {t(
                        replyExpanded
                          ? "cellular.sim.card.collapseReply"
                          : "cellular.sim.card.expandReply",
                      )}
                    </Button>
                  )}
                  {planReply &&
                    (planReply.detected_plan ||
                      planReply.detected_price ||
                      planReply.detected_expires_at ||
                      planReply.detected_renew_sms_code) && (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={syncDetected.isPending}
                        onClick={() =>
                          syncDetected.mutate({
                            ...(planReply.detected_plan
                              ? { plan_name: planReply.detected_plan }
                              : {}),
                            ...(planReply.detected_price
                              ? { plan_price: planReply.detected_price }
                              : {}),
                            ...(planReply.detected_cycle
                              ? { billing_cycle: planReply.detected_cycle }
                              : {}),
                            ...(planReply.detected_expires_at
                              ? { expires_at: planReply.detected_expires_at }
                              : {}),
                            ...(planReply.detected_renew_sms_number
                              ? {
                                  renew_sms_number:
                                    planReply.detected_renew_sms_number,
                                }
                              : {}),
                            ...(planReply.detected_renew_sms_code
                              ? {
                                  renew_sms_code:
                                    planReply.detected_renew_sms_code,
                                }
                              : {}),
                            ...(planReply.detected_url
                              ? { renew_url: planReply.detected_url }
                              : {}),
                          })
                        }
                      >
                        <SparklesIcon data-icon="inline-start" />
                        {t("cellular.sim.card.syncDetected")}
                      </Button>
                    )}
                </div>
              ) : null}
            </div>
          )}

          {commands.length > 0 && (
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t("cellular.sim.card.quickCmdTitle")}
              </span>
              <div className="flex flex-wrap gap-2">
                {commands.map((cmd) =>
                  cmd.sensitive ? (
                    <ConfirmButton
                      key={cmd.id}
                      variant="outline"
                      size="sm"
                      destructive={false}
                      title={t("cellular.sim.card.confirmSendTitle", {
                        label: cmd.label,
                      })}
                      description={t("cellular.sim.card.confirmSendDesc", {
                        number: cmd.number,
                        code: cmd.code,
                      })}
                      confirmText={t("cellular.sim.card.confirmSendBtn")}
                      pending={runCmd.isPending}
                      onConfirm={() =>
                        runCmd.mutate({
                          number: cmd.number,
                          code: cmd.code,
                          label: cmd.label,
                        })
                      }
                    >
                      <span>{cmd.label}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {cmd.code}
                      </span>
                    </ConfirmButton>
                  ) : (
                    <Button
                      key={cmd.id}
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={runCmd.isPending}
                      onClick={() =>
                        runCmd.mutate({
                          number: cmd.number,
                          code: cmd.code,
                          label: cmd.label,
                        })
                      }
                    >
                      <span>{cmd.label}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {cmd.code}
                      </span>
                    </Button>
                  ),
                )}
              </div>
            </div>
          )}

          {card.last_command && (
            <div className="rounded-xl border border-border/70 p-3 text-xs">
              <div className="flex items-center justify-between gap-2 text-muted-foreground">
                <span>
                  <strong className="font-mono text-foreground">
                    {card.last_command.code}
                  </strong>{" "}
                  → {card.last_command.number}
                </span>
                <span>{formatTime(card.last_command.at)}</span>
              </div>
              {card.last_command.error ? (
                <p className="mt-1 text-destructive">
                  {card.last_command.error}
                </p>
              ) : card.last_reply ? (
                <p className="mt-1.5 whitespace-pre-wrap leading-relaxed text-foreground/90">
                  {card.last_reply.text}
                </p>
              ) : (
                <p className="mt-1 text-muted-foreground">
                  {t("cellular.sim.card.waitingCarrierReply")}
                </p>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <FormDialog
        open={queryOpen}
        onOpenChange={setQueryOpen}
        title={t("cellular.sim.card.queryPlanBtn")}
        formId="sim-query-plan-form"
        size="sm"
        pending={askPlan.isPending || runWindow.isPending}
        dirty={Boolean(qNum.trim() && qCode.trim())}
        submitText={t("cellular.sim.card.sendBtn")}
      >
        <form
          id="sim-query-plan-form"
          className="grid grid-cols-2 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const num = qNum.trim();
            const code = qCode.trim();
            if (!num || !code) return;
            if (noSmsPath) {
              runWindow.mutate({
                number: num,
                code,
                label: t("cellular.sim.card.queryPlanBtn"),
                hold_seconds: 75,
              });
            } else {
              askPlan.mutate({ number: num, code });
            }
          }}
        >
          <Field>
            <FieldLabel>{t("cellular.sim.card.smsNumberLabel")}</FieldLabel>
            <Input
              required
              value={qNum}
              onChange={(e) => setQNum(e.target.value)}
              placeholder="10086"
              className="font-mono"
            />
          </Field>
          <Field>
            <FieldLabel>{t("cellular.sim.card.smsCodeLabel")}</FieldLabel>
            <Input
              required
              value={qCode}
              onChange={(e) => setQCode(e.target.value)}
              placeholder="CXTC"
              className="font-mono"
            />
          </Field>
        </form>
      </FormDialog>

      <FormDialog
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        title={t("cellular.sim.card.customCmdBtn")}
        formId="sim-custom-cmd-form"
        size="sm"
        pending={runCmd.isPending}
        dirty={Boolean(cNum.trim() && cCode.trim())}
        submitText={t("cellular.sim.card.sendBtn")}
      >
        <form
          id="sim-custom-cmd-form"
          className="grid grid-cols-2 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const num = cNum.trim();
            const code = cCode.trim();
            if (!num || !code) return;
            runCmd.mutate({ number: num, code, label: code });
          }}
        >
          <Field>
            <FieldLabel>{t("cellular.sim.card.smsNumberLabel")}</FieldLabel>
            <Input
              required
              value={cNum}
              onChange={(e) => setCNum(e.target.value)}
              placeholder="10086"
              className="font-mono"
            />
          </Field>
          <Field>
            <FieldLabel>{t("cellular.sim.card.smsCodeLabel")}</FieldLabel>
            <Input
              required
              value={cCode}
              onChange={(e) => setCCode(e.target.value)}
              placeholder="CXYE"
              className="font-mono"
            />
          </Field>
        </form>
      </FormDialog>
    </>
  );
}
