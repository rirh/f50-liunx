import { useState } from "react";
import { FormDialog } from "@/components/f50/form-dialog";
import { GlassCard } from "@/components/liquid-glass/glass-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AnimatedCounter } from "@/components/ui/animated-counter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { t, type Key } from "@/i18n";
import { copyText } from "@/lib/clipboard";
import { errorMessage } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  BellRingIcon,
  CalendarClockIcon,
  CheckIcon,
  CopyIcon,
  InfoIcon,
  PencilIcon,
  SmartphoneIcon,
} from "lucide-react";
import { setCardProfile, simKeys } from "../api";
import {
  CARD_PRESETS,
  DEFAULT_SCHEDULE,
  daysUntil,
  maskIccid,
  maskPhone,
} from "../presets";
import type { CardProfile, SimCardDetails } from "../types";

const CYCLES = [
  { value: "monthly", labelKey: "cellular.sim.card.cycles.monthly" },
  { value: "quarterly", labelKey: "cellular.sim.card.cycles.quarterly" },
  { value: "halfyearly", labelKey: "cellular.sim.card.cycles.halfyearly" },
  { value: "yearly", labelKey: "cellular.sim.card.cycles.yearly" },
  { value: "custom_days", labelKey: "cellular.sim.card.cycles.customDays" },
  { value: "none", labelKey: "cellular.sim.card.cycles.none" },
  { value: "custom", labelKey: "cellular.sim.card.cycles.custom" },
] as const satisfies readonly { value: string; labelKey: Key }[];

function CopyChip({
  label,
  copyName,
  value,
}: {
  label: string;
  copyName?: string;
  value: string;
}) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      className="gap-1.5 font-mono text-xs"
      onClick={async () => {
        try {
          await copyText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
          toast.success(
            t("cellular.sim.card.copiedLabel", { label: copyName ?? label }),
          );
        } catch (e) {
          toast.error(t("cellular.sim.card.copyFailed"), {
            description: errorMessage(e),
          });
        }
      }}
    >
      {done ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
      {label}
    </Button>
  );
}

export function CardOverview({ card }: { card: SimCardDetails }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<CardProfile>(card.profile);

  const save = useMutation({
    mutationFn: (p: Partial<CardProfile>) => {
      const payload: Record<string, unknown> = { card_key: card.card_key };
      for (const [k, v] of Object.entries(p)) {
        if (v === undefined) continue;
        if (k === "notes" && v === "") continue;
        if (k === "renew_note" && v === "" && !card.profile.renew_note) continue;
        if (
          k === "cycle_days" &&
          v === 0 &&
          card.profile.cycle_days === undefined
        )
          continue;
        if (
          (k === "plan_sms_number" || k === "plan_sms_code") &&
          v === "" &&
          card.profile[k] === undefined
        )
          continue;
        payload[k] = v;
      }
      return setCardProfile(payload as Parameters<typeof setCardProfile>[0]);
    },
    onSuccess: (next) => {
      qc.setQueryData(simKeys.card, next);
      void qc.invalidateQueries({ queryKey: simKeys.cardSummary });
      toast.success(t("cellular.sim.card.saved"));
      setOpen(false);
    },
    onError: (e) =>
      toast.error(t("cellular.sim.card.saveFailed"), {
        description: errorMessage(e),
      }),
  });

  const p = card.profile;
  const sched = card.schedule ?? DEFAULT_SCHEDULE;
  const isLongTerm = p.billing_cycle === "none";
  const remaining = isLongTerm ? null : daysUntil(p.expires_at);
  const isExpired = remaining != null && remaining < 0;
  const isExpiringSoon =
    remaining != null && remaining >= 0 && remaining <= (p.remind_days || 15);

  const openEditor = () => {
    setDraft({ ...card.profile });
    setOpen(true);
  };

  const applyPreset = (presetId: string) => {
    const preset = CARD_PRESETS.find((x) => x.id === presetId);
    if (!preset) return;
    setDraft((prev) => ({ ...prev, ...preset.defaults }));
  };

  const cycleLabel = (cycle: string, days: number) => {
    if (cycle === "custom_days" && days > 0) {
      return t("cellular.sim.card.cycleDaysText", { days });
    }
    const found = CYCLES.find((c) => c.value === cycle);
    return found ? t(found.labelKey) : cycle || "—";
  };

  const automationParts = [
    sched.tg_remind && t("cellular.sim.card.autoTgLabel"),
    sched.auto_renew && t("cellular.sim.card.autoRenewLabel"),
  ].filter(Boolean);

  return (
    <>
      <GlassCard
        className="rounded-2xl border border-border/60 p-5"
        tint={0.85}
        blur={6}
        optics={{ borderAlpha: 0.08, outlineAlpha: 0.04 }}
      >
        <div className="flex flex-col gap-4">
          {card.identity_ready === false && (
            <Alert>
              <InfoIcon />
              <AlertDescription>
                {t("cellular.sim.card.identityPending")}
              </AlertDescription>
            </Alert>
          )}

          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold tracking-tight">
                {p.alias ||
                  (card.carrier.code !== "unknown"
                    ? card.carrier.name
                    : t("cellular.sim.card.defaultTitle"))}
              </h2>
              {card.slot != null && (
                <Badge variant="outline">SIM{card.slot}</Badge>
              )}
              {card.carrier.code !== "unknown" && p.alias && (
                <Badge variant="secondary">{card.carrier.name}</Badge>
              )}
              {card.carrier.is_iot && (
                <Badge variant="outline">
                  {t("cellular.sim.card.iotBadge")}
                </Badge>
              )}
              {isExpired && (
                <Badge variant="destructive">
                  {t("cellular.sim.card.expiredBadge")}
                </Badge>
              )}
              {isExpiringSoon && (
                <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300">
                  {t("cellular.sim.card.expiringBadge")}
                </Badge>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {card.msisdn && (
                <CopyChip
                  label={maskPhone(card.msisdn)}
                  copyName={t("cellular.sim.card.ownNumber")}
                  value={card.msisdn}
                />
              )}
              {card.iccid && (
                <CopyChip
                  label={`ICCID ${maskIccid(card.iccid)}`}
                  copyName="ICCID"
                  value={card.iccid}
                />
              )}
              <Button size="sm" variant="outline" onClick={openEditor}>
                <PencilIcon data-icon="inline-start" />
                {t("cellular.sim.card.editProfile")}
              </Button>
            </div>
          </div>

          {/* 3 compact metric tiles */}
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl bg-muted/60 px-4 py-3">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <SmartphoneIcon className="size-3.5" />
                <span>{t("cellular.sim.card.planMetric")}</span>
              </div>
              <div className="mt-1 truncate text-base font-semibold tracking-tight">
                {p.plan_name || t("cellular.sim.card.unset")}
              </div>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {[
                  p.plan_price,
                  cycleLabel(p.billing_cycle, p.cycle_days ?? 0),
                ]
                  .filter(Boolean)
                  .join(" · ") || "—"}
              </p>
            </div>

            <div className="rounded-xl bg-muted/60 px-4 py-3">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <CalendarClockIcon className="size-3.5" />
                <span>{t("cellular.sim.card.expiryMetric")}</span>
              </div>
              <div
                className={cn(
                  "mt-1 text-xl font-semibold tracking-tight",
                  isExpired
                    ? "text-destructive"
                    : isExpiringSoon
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-foreground",
                )}
              >
                {isLongTerm ? (
                  <span className="text-base font-semibold">
                    {t("cellular.sim.card.cycles.none")}
                  </span>
                ) : remaining != null ? (
                  isExpired ? (
                    <AnimatedCounter
                      value={Math.abs(remaining)}
                      prefix={t("cellular.sim.card.expiredDays")}
                      suffix={t("cellular.sim.card.daysSuffix")}
                    />
                  ) : (
                    <AnimatedCounter
                      value={remaining}
                      suffix={t("cellular.sim.card.daysSuffix")}
                    />
                  )
                ) : (
                  <span className="text-base font-medium text-muted-foreground">
                    {t("cellular.sim.card.unset")}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {isLongTerm
                  ? t("cellular.sim.card.longTermHint")
                  : p.expires_at || "—"}
              </p>
            </div>

            <div className="rounded-xl bg-muted/60 px-4 py-3">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <BellRingIcon className="size-3.5" />
                <span>{t("cellular.sim.card.automationMetric")}</span>
              </div>
              <div className="mt-1 truncate text-base font-semibold tracking-tight">
                {automationParts.length > 0
                  ? automationParts.join(" · ")
                  : t("cellular.sim.card.autoOff")}
              </div>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {card.renewals.length > 0
                  ? t("cellular.sim.card.renewSummary", {
                      count: card.renewals.length,
                      date: card.renewals[0].date,
                    })
                  : t("cellular.sim.card.noRenewalsLine")}
              </p>
            </div>
          </div>
        </div>
      </GlassCard>

      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={t("cellular.sim.card.editTitle")}
        formId="sim-card-profile-form"
        size="lg"
        pending={save.isPending}
        dirty
        submitText={t("common.action.save")}
      >
        <form
          id="sim-card-profile-form"
          className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pr-1"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(draft);
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel>{t("cellular.sim.card.presetLabel")}</FieldLabel>
              <Select
                value={
                  CARD_PRESETS.some((x) => x.id === draft.preset)
                    ? draft.preset
                    : "custom"
                }
                onValueChange={(v) => {
                  if (v === "custom") {
                    setDraft((d) => ({ ...d, preset: "" }));
                  } else {
                    applyPreset(v);
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue
                    placeholder={t("cellular.sim.card.presetPlaceholder")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {CARD_PRESETS.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.label}
                    </SelectItem>
                  ))}
                  <SelectItem value="custom">
                    {t("cellular.sim.card.presetCustom")}
                  </SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel>{t("cellular.sim.card.aliasLabel")}</FieldLabel>
              <Input
                value={draft.alias}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, alias: e.target.value }))
                }
                placeholder={t("cellular.sim.card.aliasPlaceholder")}
              />
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel>{t("cellular.sim.card.planNameLabel")}</FieldLabel>
              <Input
                value={draft.plan_name}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, plan_name: e.target.value }))
                }
                placeholder={t("cellular.sim.card.planNamePlaceholder")}
              />
            </Field>
            <Field>
              <FieldLabel>{t("cellular.sim.card.planPriceLabel")}</FieldLabel>
              <Input
                value={draft.plan_price}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, plan_price: e.target.value }))
                }
                placeholder={t("cellular.sim.card.planPricePlaceholder")}
              />
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel>{t("cellular.sim.card.cycleLabel")}</FieldLabel>
              <Select
                value={draft.billing_cycle || "monthly"}
                onValueChange={(v) =>
                  setDraft((d) => ({ ...d, billing_cycle: v }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CYCLES.map((c) => (
                    <SelectItem key={c.value} value={c.value}>
                      {t(c.labelKey)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {draft.billing_cycle === "custom_days" ? (
              <Field>
                <FieldLabel>{t("cellular.sim.card.cycleDaysLabel")}</FieldLabel>
                <Input
                  type="number"
                  min={1}
                  max={3650}
                  value={draft.cycle_days || ""}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      cycle_days: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  placeholder="30"
                />
              </Field>
            ) : (
              <Field>
                <FieldLabel>{t("cellular.sim.card.activatedLabel")}</FieldLabel>
                <Input
                  type="date"
                  value={draft.activated_at}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, activated_at: e.target.value }))
                  }
                />
              </Field>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {draft.billing_cycle === "custom_days" && (
              <Field>
                <FieldLabel>{t("cellular.sim.card.activatedLabel")}</FieldLabel>
                <Input
                  type="date"
                  value={draft.activated_at}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, activated_at: e.target.value }))
                  }
                />
              </Field>
            )}
            {draft.billing_cycle !== "none" && (
              <Field>
                <FieldLabel>{t("cellular.sim.card.expiresLabel")}</FieldLabel>
                <Input
                  type="date"
                  value={draft.expires_at}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, expires_at: e.target.value }))
                  }
                />
              </Field>
            )}
          </div>

          <div className="grid gap-3 border-t pt-3 sm:grid-cols-2">
            <Field>
              <FieldLabel>{t("cellular.sim.card.planSmsNumLabel")}</FieldLabel>
              <Input
                value={draft.plan_sms_number ?? ""}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, plan_sms_number: e.target.value }))
                }
                placeholder={card.carrier.plan_sms_number || "10086"}
                className="font-mono"
              />
            </Field>
            <Field>
              <FieldLabel>
                {t("cellular.sim.card.planSmsCodeLabel")}
              </FieldLabel>
              <Input
                value={draft.plan_sms_code ?? ""}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, plan_sms_code: e.target.value }))
                }
                placeholder={card.carrier.plan_sms_code || "CXTC"}
                className="font-mono"
              />
            </Field>
          </div>
        </form>
      </FormDialog>
    </>
  );
}
