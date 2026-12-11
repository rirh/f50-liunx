import { useState } from "react";
import { ConfirmButton } from "@/components/f50/confirm-button";
import { FormDialog } from "@/components/f50/form-dialog";
import { Group, Row } from "@/components/f50/grouped-list";
import { JobProgress } from "@/components/f50/job-progress";
import { PendingButton } from "@/components/f50/pending-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DeleteButton } from "@/components/ui/delete-button";
import { Field, FieldContent, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { errorMessage, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PushDialog } from "@/views/sms/components/push-dialog";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  BellRingIcon,
  ExternalLinkIcon,
  HistoryIcon,
  PlayIcon,
  PlusIcon,
  Settings2Icon,
} from "lucide-react";
import {
  addCardRenewal,
  deleteCardRenewal,
  runCardRenewal,
  setCardSchedule,
  simKeys,
  testCardRemind,
} from "../api";
import {
  DEFAULT_SCHEDULE,
  addCycleToDate,
  formatAmount,
  isSafeHttpUrl,
} from "../presets";
import type { RenewalSchedule, SimCardDetails } from "../types";

interface ScheduleDraft extends RenewalSchedule {
  remind_days: number;
  renew_sms_number: string;
  renew_sms_code: string;
  renew_url: string;
  renew_note: string;
}

function makeDraft(card: SimCardDetails): ScheduleDraft {
  return {
    ...(card.schedule ?? DEFAULT_SCHEDULE),
    remind_days: card.profile.remind_days,
    renew_sms_number: card.profile.renew_sms_number,
    renew_sms_code: card.profile.renew_sms_code,
    renew_url: card.profile.renew_url,
    renew_note: card.profile.renew_note,
  };
}

export function RenewalCard({ card }: { card: SimCardDetails }) {
  const qc = useQueryClient();
  const [schedOpen, setSchedOpen] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const [renewOpen, setRenewOpen] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ScheduleDraft>(() => makeDraft(card));

  const [rDate, setRDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [rAmount, setRAmount] = useState(
    card.profile.plan_price.replace(/[^\d.]/g, ""),
  );
  const [rNextExp, setRNextExp] = useState(() =>
    addCycleToDate(
      card.profile.expires_at,
      card.profile.billing_cycle,
      card.profile.cycle_days,
    ),
  );
  const [rMethod, setRMethod] = useState("");
  const [rNote, setRNote] = useState("");

  const updateCache = (next: SimCardDetails) => {
    qc.setQueryData(simKeys.card, next);
    void qc.invalidateQueries({ queryKey: simKeys.cardSummary });
  };

  const saveSched = useMutation({
    mutationFn: (d: ScheduleDraft) =>
      setCardSchedule({
        card_key: card.card_key,
        tg_remind: d.tg_remind,
        remind_days: d.remind_days,
        remind_repeat: d.remind_repeat,
        remind_time: d.remind_time,
        auto_renew: d.auto_renew,
        auto_renew_trigger: d.auto_renew_trigger,
        auto_renew_days_before: d.auto_renew_days_before,
        auto_renew_day: d.auto_renew_day,
        auto_renew_date: d.auto_renew_date,
        auto_renew_time: d.auto_renew_time,
        auto_renew_sms_window: d.auto_renew_sms_window,
        auto_renew_notify_tg: d.auto_renew_notify_tg,
        renew_sms_number: d.renew_sms_number,
        renew_sms_code: d.renew_sms_code,
        renew_url: d.renew_url,
        renew_note: d.renew_note,
      }),
    onSuccess: (next) => {
      updateCache(next);
      setSchedOpen(false);
      toast.success(t("cellular.sim.card.scheduleSaved"));
    },
    onError: (e) =>
      toast.error(t("cellular.sim.card.saveFailed"), {
        description: errorMessage(e),
      }),
  });

  const testTg = useMutation({
    mutationFn: testCardRemind,
    onSuccess: (next) => {
      updateCache(next);
      toast.success(t("cellular.sim.card.tgTestSent"));
    },
    onError: (e) =>
      toast.error(t("cellular.sim.card.tgTestFailed"), {
        description: errorMessage(e),
      }),
  });

  const runNow = useMutation({
    mutationFn: runCardRenewal,
    onSuccess: (next) => {
      updateCache(next);
      if (next.job) setJobId(next.job);
      toast.success(t("cellular.sim.card.renewTriggered"));
    },
    onError: (e) =>
      toast.error(t("cellular.sim.card.sendFailed"), {
        description: errorMessage(e),
      }),
  });

  const addRenewal = useMutation({
    mutationFn: addCardRenewal,
    onSuccess: (next) => {
      updateCache(next);
      toast.success(t("cellular.sim.card.renewalAdded"));
      setRenewOpen(false);
    },
    onError: (e) =>
      toast.error(t("cellular.sim.card.recordFailed"), {
        description: errorMessage(e),
      }),
  });

  const delRenewal = useMutation({
    mutationFn: (id: string) =>
      deleteCardRenewal({ card_key: card.card_key, id }),
    onSuccess: (next) => {
      updateCache(next);
      toast.success(t("cellular.sim.card.renewalDeleted"));
    },
    onError: (e) =>
      toast.error(t("cellular.sim.card.deleteFailed"), {
        description: errorMessage(e),
      }),
  });

  const p = card.profile;
  const s = card.schedule ?? DEFAULT_SCHEDULE;
  const safeRenewUrl =
    p.renew_url.trim() && isSafeHttpUrl(p.renew_url) ? p.renew_url.trim() : "";
  const renewUrlOk = isSafeHttpUrl(draft.renew_url);
  const canSaveSched =
    renewUrlOk &&
    (!draft.auto_renew ||
      (Boolean(draft.renew_sms_number.trim()) &&
        Boolean(draft.renew_sms_code.trim()) &&
        (draft.auto_renew_trigger !== "fixed_date" ||
          Boolean(draft.auto_renew_date))));

  const tgSummary = s.tg_remind
    ? t("cellular.sim.card.tgSummary", {
        days: p.remind_days,
        time: s.remind_time || "09:00",
        repeat:
          s.remind_repeat === "daily"
            ? t("cellular.sim.card.repeatDaily")
            : t("cellular.sim.card.repeatOnce"),
      })
    : t("cellular.sim.card.autoOff");

  const renewSummary = !s.auto_renew
    ? t("cellular.sim.card.autoOff")
    : s.auto_renew_trigger === "monthly_day"
      ? t("cellular.sim.card.renewMonthlySummary", {
          day: s.auto_renew_day,
          time: s.auto_renew_time || "09:00",
        })
      : s.auto_renew_trigger === "fixed_date"
        ? t("cellular.sim.card.renewDateSummary", {
            date: s.auto_renew_date || "—",
            time: s.auto_renew_time || "09:00",
          })
        : t("cellular.sim.card.renewExpirySummary", {
            days: s.auto_renew_days_before,
            time: s.auto_renew_time || "09:00",
          });

  const hasRenewSms =
    Boolean(p.renew_sms_number.trim()) && Boolean(p.renew_sms_code.trim());

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{t("cellular.sim.card.renewTitle")}</CardTitle>
          <CardAction className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setDraft(makeDraft(card));
                setSchedOpen(true);
              }}
            >
              <Settings2Icon data-icon="inline-start" />
              {t("cellular.sim.card.configScheduleBtn")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setRDate(new Date().toISOString().slice(0, 10));
                setRAmount(p.plan_price.replace(/[^\d.]/g, ""));
                setRNextExp(
                  addCycleToDate(p.expires_at, p.billing_cycle, p.cycle_days),
                );
                setRMethod("");
                setRNote("");
                setRenewOpen(true);
              }}
            >
              <PlusIcon data-icon="inline-start" />
              {t("cellular.sim.card.addRenewalBtn")}
            </Button>
          </CardAction>
        </CardHeader>

        <CardContent className="flex flex-col gap-4">
          <Group>
            <Row label={t("cellular.sim.card.tgRemindRow")} wrap>
              <div className="flex flex-col items-end gap-1">
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Badge variant={s.tg_remind ? "secondary" : "outline"}>
                    {s.tg_remind
                      ? t("cellular.sim.card.enabledBadge")
                      : t("cellular.sim.card.disabledBadge")}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    {tgSummary}
                  </span>
                  {!card.telegram_ready ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => setPushOpen(true)}
                    >
                      {t("cellular.sim.card.setupTgBtn")}
                    </Button>
                  ) : (
                    <PendingButton
                      type="button"
                      size="xs"
                      variant="outline"
                      pending={testTg.isPending}
                      onClick={() => testTg.mutate()}
                    >
                      <BellRingIcon data-icon="inline-start" />
                      {t("cellular.sim.card.testBtn")}
                    </PendingButton>
                  )}
                </div>
                {s.last_remind_error && (
                  <span className="text-xs text-destructive">
                    {s.last_remind_error}
                  </span>
                )}
              </div>
            </Row>

            <Row label={t("cellular.sim.card.autoRenewRow")} wrap>
              <div className="flex flex-col items-end gap-1">
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Badge variant={s.auto_renew ? "secondary" : "outline"}>
                    {s.auto_renew
                      ? t("cellular.sim.card.enabledBadge")
                      : t("cellular.sim.card.disabledBadge")}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    {renewSummary}
                  </span>
                  {hasRenewSms && (
                    <ConfirmButton
                      size="xs"
                      variant="outline"
                      destructive={false}
                      title={t("cellular.sim.card.runRenewConfirmTitle")}
                      description={t("cellular.sim.card.runRenewConfirmDesc", {
                        code: p.renew_sms_code,
                        number: p.renew_sms_number,
                      })}
                      confirmText={t("cellular.sim.card.runNowBtn")}
                      pending={runNow.isPending}
                      onConfirm={() => runNow.mutate()}
                    >
                      <PlayIcon data-icon="inline-start" />
                      {t("cellular.sim.card.runNowBtn")}
                    </ConfirmButton>
                  )}
                </div>
                {hasRenewSms && (
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {p.renew_sms_code} → {p.renew_sms_number}
                  </span>
                )}
                {s.last_auto_renew_at != null && (
                  <span
                    className={cn(
                      "text-[11px]",
                      s.last_auto_renew_ok === false
                        ? "text-destructive"
                        : "text-muted-foreground",
                    )}
                  >
                    {formatTime(s.last_auto_renew_at)}
                    {s.last_auto_renew_error
                      ? ` · ${s.last_auto_renew_error}`
                      : ""}
                  </span>
                )}
              </div>
            </Row>

            {safeRenewUrl && (
              <Row label={t("cellular.sim.card.renewUrlShort")}>
                <Button asChild size="xs" variant="secondary">
                  <a
                    href={safeRenewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t("cellular.sim.card.openRenewUrl")}
                    <ExternalLinkIcon data-icon="inline-end" />
                  </a>
                </Button>
              </Row>
            )}
          </Group>

          {jobId && (
            <JobProgress
              id={jobId}
              title={t("cellular.sim.card.runNowBtn")}
              onDone={() => void qc.invalidateQueries({ queryKey: simKeys.card })}
            />
          )}

          {p.renew_note && (
            <p className="whitespace-pre-wrap rounded-xl bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              {p.renew_note}
            </p>
          )}

          {/* Renewal history */}
          <div className="flex flex-col gap-2 border-t pt-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <HistoryIcon className="size-3.5" />
              <span>{t("cellular.sim.card.historyTitle")}</span>
            </div>
            {card.renewals.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("cellular.sim.card.noRenewalsLine")}
              </p>
            ) : (
              <div className="flex flex-col divide-y rounded-xl border border-border/70">
                {card.renewals.map((r) => {
                  const amt = formatAmount(r.amount);
                  return (
                    <div
                      key={r.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium tabular-nums">
                            {r.date}
                          </span>
                          {amt && (
                            <Badge variant="secondary" className="tabular-nums">
                              {amt}
                            </Badge>
                          )}
                          {r.method && (
                            <span className="text-muted-foreground">
                              {r.method}
                            </span>
                          )}
                        </div>
                        <span className="text-muted-foreground">
                          {r.new_expires_at
                            ? t("cellular.sim.card.renewedUntil", {
                                date: r.new_expires_at,
                              })
                            : t("cellular.sim.card.noNewExpiry")}
                          {r.note ? ` · ${r.note}` : ""}
                        </span>
                      </div>
                      <DeleteButton
                        className={cn(
                          "shrink-0 origin-right scale-85",
                          delRenewal.isPending &&
                            "pointer-events-none opacity-50",
                        )}
                        labels={{
                          trigger: t("cellular.sim.card.deleteRenewalLabel"),
                          confirm: t("common.action.confirmDelete"),
                          cancel: t("common.action.cancel"),
                          deleted: t("common.state.deleted"),
                          kept: t("common.state.kept"),
                        }}
                        onConfirm={() => delRenewal.mutate(r.id)}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <FormDialog
        open={schedOpen}
        onOpenChange={setSchedOpen}
        title={t("cellular.sim.card.scheduleDialogTitle")}
        formId="sim-schedule-form"
        size="lg"
        pending={saveSched.isPending}
        dirty={canSaveSched}
        submitText={t("common.action.save")}
      >
        <form
          id="sim-schedule-form"
          className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pr-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSaveSched) return;
            saveSched.mutate(draft);
          }}
        >
          {/* Section 1: Telegram Reminder */}
          <div className="flex flex-col gap-3 rounded-xl border p-3.5">
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="sim-tg-remind">
                  {t("cellular.sim.card.tgRemindRow")}
                </FieldLabel>
              </FieldContent>
              <Switch
                id="sim-tg-remind"
                checked={draft.tg_remind}
                onCheckedChange={(v) =>
                  setDraft((d) => ({ ...d, tg_remind: v }))
                }
              />
            </Field>

            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">
                {card.telegram_ready
                  ? t("cellular.sim.card.tgBotReady")
                  : t("cellular.sim.card.tgBotUnset")}
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setPushOpen(true)}
              >
                {t("cellular.sim.card.setupTgBtn")}
              </Button>
            </div>

            {draft.tg_remind && (
              <div className="grid gap-3 sm:grid-cols-3">
                <Field>
                  <FieldLabel>
                    {t("cellular.sim.card.remindDaysLabel")}
                  </FieldLabel>
                  <Input
                    type="number"
                    min={0}
                    max={365}
                    value={draft.remind_days}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        remind_days: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel>{t("cellular.sim.card.timeLabel")}</FieldLabel>
                  <Input
                    type="time"
                    value={draft.remind_time}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, remind_time: e.target.value }))
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel>{t("cellular.sim.card.repeatLabel")}</FieldLabel>
                  <Select
                    value={draft.remind_repeat || "once"}
                    onValueChange={(v) =>
                      setDraft((d) => ({ ...d, remind_repeat: v }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="once">
                        {t("cellular.sim.card.repeatOnce")}
                      </SelectItem>
                      <SelectItem value="daily">
                        {t("cellular.sim.card.repeatDaily")}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
              </div>
            )}
          </div>

          {/* Section 2: Scheduled SMS Renewal */}
          <div className="flex flex-col gap-3 rounded-xl border p-3.5">
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="sim-auto-renew">
                  {t("cellular.sim.card.autoRenewRow")}
                </FieldLabel>
              </FieldContent>
              <Switch
                id="sim-auto-renew"
                checked={draft.auto_renew}
                onCheckedChange={(v) =>
                  setDraft((d) => ({ ...d, auto_renew: v }))
                }
              />
            </Field>

            {draft.auto_renew && (
              <div className="grid gap-3 sm:grid-cols-3">
                <Field>
                  <FieldLabel>
                    {t("cellular.sim.card.triggerLabel")}
                  </FieldLabel>
                  <Select
                    value={draft.auto_renew_trigger || "before_expiry"}
                    onValueChange={(v) =>
                      setDraft((d) => ({ ...d, auto_renew_trigger: v }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="before_expiry">
                        {t("cellular.sim.card.triggerBeforeExpiry")}
                      </SelectItem>
                      <SelectItem value="monthly_day">
                        {t("cellular.sim.card.triggerMonthlyDay")}
                      </SelectItem>
                      <SelectItem value="fixed_date">
                        {t("cellular.sim.card.triggerFixedDate")}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </Field>

                {draft.auto_renew_trigger === "monthly_day" ? (
                  <Field>
                    <FieldLabel>
                      {t("cellular.sim.card.monthlyDayLabel")}
                    </FieldLabel>
                    <Input
                      type="number"
                      min={1}
                      max={31}
                      value={draft.auto_renew_day}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          auto_renew_day: Math.min(
                            31,
                            Math.max(1, Number(e.target.value) || 1),
                          ),
                        }))
                      }
                    />
                  </Field>
                ) : draft.auto_renew_trigger === "fixed_date" ? (
                  <Field>
                    <FieldLabel>
                      {t("cellular.sim.card.fixedDateLabel")}
                    </FieldLabel>
                    <Input
                      type="date"
                      value={draft.auto_renew_date}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          auto_renew_date: e.target.value,
                        }))
                      }
                    />
                  </Field>
                ) : (
                  <Field>
                    <FieldLabel>
                      {t("cellular.sim.card.daysBeforeLabel")}
                    </FieldLabel>
                    <Input
                      type="number"
                      min={0}
                      max={60}
                      value={draft.auto_renew_days_before}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          auto_renew_days_before: Math.max(
                            0,
                            Number(e.target.value) || 0,
                          ),
                        }))
                      }
                    />
                  </Field>
                )}

                <Field>
                  <FieldLabel>{t("cellular.sim.card.timeLabel")}</FieldLabel>
                  <Input
                    type="time"
                    value={draft.auto_renew_time}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        auto_renew_time: e.target.value,
                      }))
                    }
                  />
                </Field>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel>
                  {t("cellular.sim.card.renewSmsNumLabel")}
                </FieldLabel>
                <Input
                  value={draft.renew_sms_number}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      renew_sms_number: e.target.value,
                    }))
                  }
                  placeholder={card.carrier.plan_sms_number || "10086"}
                  className="font-mono"
                />
              </Field>
              <Field>
                <FieldLabel>
                  {t("cellular.sim.card.renewSmsCodeLabel")}
                </FieldLabel>
                <Input
                  value={draft.renew_sms_code}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      renew_sms_code: e.target.value,
                    }))
                  }
                  className="font-mono"
                />
              </Field>
            </div>

            {draft.auto_renew && (
              <div className="flex flex-col gap-2 pt-1">
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor="sim-auto-4g">
                      {t("cellular.sim.card.auto4gWindowLabel")}
                    </FieldLabel>
                  </FieldContent>
                  <Switch
                    id="sim-auto-4g"
                    checked={draft.auto_renew_sms_window}
                    onCheckedChange={(v) =>
                      setDraft((d) => ({ ...d, auto_renew_sms_window: v }))
                    }
                  />
                </Field>
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor="sim-auto-tg">
                      {t("cellular.sim.card.autoNotifyTgLabel")}
                    </FieldLabel>
                  </FieldContent>
                  <Switch
                    id="sim-auto-tg"
                    checked={draft.auto_renew_notify_tg}
                    onCheckedChange={(v) =>
                      setDraft((d) => ({ ...d, auto_renew_notify_tg: v }))
                    }
                  />
                </Field>
              </div>
            )}
          </div>

          {/* Section 3: Optional URL & note */}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field data-invalid={!renewUrlOk || undefined}>
              <FieldLabel>{t("cellular.sim.card.renewUrlLabel")}</FieldLabel>
              <Input
                value={draft.renew_url}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, renew_url: e.target.value }))
                }
                aria-invalid={!renewUrlOk || undefined}
                placeholder="https://"
                className="font-mono text-xs"
              />
            </Field>
            <Field>
              <FieldLabel>{t("cellular.sim.card.renewNoteLabel")}</FieldLabel>
              <Input
                value={draft.renew_note}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, renew_note: e.target.value }))
                }
                placeholder={t("cellular.sim.card.renewNotePlaceholder")}
              />
            </Field>
          </div>
        </form>
      </FormDialog>

      <PushDialog
        open={pushOpen}
        onOpenChange={(next) => {
          setPushOpen(next);
          if (!next) void qc.invalidateQueries({ queryKey: simKeys.card });
        }}
      />

      <FormDialog
        open={renewOpen}
        onOpenChange={setRenewOpen}
        title={t("cellular.sim.card.addRenewalTitle")}
        formId="sim-card-renewal-form"
        pending={addRenewal.isPending}
        dirty={Boolean(rDate)}
        submitText={t("common.action.save")}
      >
        <form
          id="sim-card-renewal-form"
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            addRenewal.mutate({
              card_key: card.card_key,
              date: rDate,
              amount: rAmount,
              new_expires_at: rNextExp,
              method: rMethod,
              note: rNote,
            });
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel>
                {t("cellular.sim.card.renewalDateLabel")}
              </FieldLabel>
              <Input
                type="date"
                required
                value={rDate}
                onChange={(e) => setRDate(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>
                {t("cellular.sim.card.renewalAmountLabel")}
              </FieldLabel>
              <Input
                value={rAmount}
                onChange={(e) => setRAmount(e.target.value)}
                placeholder="50"
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel>
                {t("cellular.sim.card.renewalNewExpiryLabel")}
              </FieldLabel>
              <Input
                type="date"
                value={rNextExp}
                onChange={(e) => setRNextExp(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>
                {t("cellular.sim.card.renewalMethodLabel")}
              </FieldLabel>
              <Input
                value={rMethod}
                onChange={(e) => setRMethod(e.target.value)}
                placeholder={t("cellular.sim.card.renewalMethodPh")}
              />
            </Field>
          </div>
          <Field>
            <FieldLabel>{t("cellular.sim.card.renewalNoteLabel")}</FieldLabel>
            <Input
              value={rNote}
              onChange={(e) => setRNote(e.target.value)}
            />
          </Field>
        </form>
      </FormDialog>
    </>
  );
}
