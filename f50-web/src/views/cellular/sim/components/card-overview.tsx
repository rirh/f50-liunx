import { useState } from "react";
import { FormDialog } from "@/components/f50/form-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AnimatedCounter } from "@/components/ui/animated-counter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import { CheckIcon, CopyIcon, InfoIcon, PencilIcon } from "lucide-react";
import { setCardProfile, simKeys } from "../api";
import {
  CARD_PRESETS,
  DEFAULT_SCHEDULE,
  daysUntil,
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

  const cleanPlanName = (() => {
    const raw = (p.plan_name || "").trim();
    if (!raw || raw.startsWith("的") || /套外资费|标准收费/.test(raw)) {
      return "";
    }
    return raw;
  })();

  const cardTitle =
    p.alias ||
    (card.carrier.code !== "unknown"
      ? card.carrier.name
      : t("cellular.sim.card.defaultTitle"));

  const subtitle = [
    card.carrier.code !== "unknown" && p.alias ? card.carrier.name : null,
    card.slot != null ? `SIM${card.slot}` : null,
    cleanPlanName || null,
    p.plan_price || null,
    p.billing_cycle && p.billing_cycle !== "none"
      ? cycleLabel(p.billing_cycle, p.cycle_days ?? 0)
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <Card>
        <CardContent className="flex flex-col gap-3">
          {card.identity_ready === false && (
            <Alert>
              <InfoIcon />
              <AlertDescription>
                {t("cellular.sim.card.identityPending")}
              </AlertDescription>
            </Alert>
          )}

          {/* Line 1 & 2: Title + natural subtitle on left, Remaining days spotlight + edit on right */}
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-xl font-semibold tracking-tight">
                  {cardTitle}
                </h2>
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
              {subtitle && (
                <p className="mt-1 truncate text-xs text-muted-foreground">
                  {subtitle}
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-start gap-2.5">
              {!isLongTerm && remaining != null && (
                <div className="text-right">
                  <div
                    className={cn(
                      "text-2xl leading-none font-bold tracking-tight tabular-nums",
                      isExpired
                        ? "text-destructive"
                        : isExpiringSoon
                          ? "text-amber-600 dark:text-amber-400"
                          : "text-foreground",
                    )}
                  >
                    {isExpired ? (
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
                    )}
                  </div>
                  {p.expires_at && (
                    <div className="mt-1 text-[11px] text-muted-foreground tabular-nums">
                      {p.expires_at}
                    </div>
                  )}
                </div>
              )}
              <Button
                size="icon-sm"
                variant="ghost"
                className="-mr-1 rounded-full text-muted-foreground hover:text-foreground"
                title={t("cellular.sim.card.editProfile")}
                aria-label={t("cellular.sim.card.editProfile")}
                onClick={openEditor}
              >
                <PencilIcon className="size-4" />
              </Button>
            </div>
          </div>

          {/* Line 3: Quiet pill strip for copyable IDs & active status */}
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
                label={`ICCID ···${card.iccid.slice(-4)}`}
                copyName="ICCID"
                value={card.iccid}
              />
            )}
            {p.bound_imei && (
              <CopyChip
                label={`IMEI ···${p.bound_imei.slice(-6)}`}
                copyName="IMEI"
                value={p.bound_imei}
              />
            )}
            {p.sa_sms_supported === false && (
              <span className="inline-flex h-6 items-center gap-1.5 rounded-full bg-amber-500/10 px-2.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                <span
                  aria-hidden
                  className="size-1.5 rounded-full bg-amber-500"
                />
                {t("cellular.sim.imei.saSmsUnsupported")}
              </span>
            )}
            {automationParts.map((label) => (
              <span
                key={String(label)}
                className="inline-flex h-6 items-center gap-1.5 rounded-full bg-muted px-2.5 text-[11px] font-medium text-muted-foreground"
              >
                <span
                  aria-hidden
                  className="size-1.5 rounded-full bg-emerald-500"
                />
                {label}
              </span>
            ))}
          </div>
        </CardContent>
      </Card>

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
