import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { t } from "@/i18n";
import { reportFormError } from "@/lib/form-error";
import { type OnJob, useLockSet } from "../use-lock-set";

/** EN-DC (a job, no stack restart) and the boot replay switch (saved at once). */
export function OptionsCard({
  endc,
  endcRaw,
  autoApply,
  disabled,
  onJob,
}: {
  endc: boolean | null;
  endcRaw?: string | null;
  autoApply: boolean;
  disabled: boolean;
  onJob: OnJob;
}) {
  const endcSet = useLockSet(onJob);
  const replaySet = useLockSet(onJob);
  let endcHint = t("cellular.locks.options.endcHint");
  if (endcSet.isPending) {
    endcHint = t("cellular.locks.options.submitting");
  } else if (endc == null) {
    endcHint = endcRaw
      ? t("cellular.locks.options.endcUnknownRaw", { raw: endcRaw })
      : t("cellular.locks.options.endcUnknown");
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("cellular.locks.options.title")}</CardTitle>
        <CardDescription>
          {t("cellular.locks.options.description")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field
            orientation="horizontal"
            data-disabled={disabled || endcSet.isPending}
          >
            <FieldContent>
              <FieldLabel id="lock-endc-label">
                {t("cellular.locks.options.endc")}
              </FieldLabel>
              <FieldDescription>{endcHint}</FieldDescription>
            </FieldContent>
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              spacing={0}
              aria-labelledby="lock-endc-label"
              value={endc == null ? "" : endc ? "on" : "off"}
              disabled={disabled || endcSet.isPending}
              aria-busy={endcSet.isPending}
              onValueChange={(value) => {
                if (value !== "on" && value !== "off") return;
                endcSet.mutate(
                  {
                    kind: "endc",
                    value,
                    title:
                      value === "on"
                        ? t("cellular.locks.options.endcOn")
                        : t("cellular.locks.options.endcOff"),
                  },
                  { onError: (e) => reportFormError(e) },
                );
              }}
            >
              <ToggleGroupItem value="on">{t("common.state.on")}</ToggleGroupItem>
              <ToggleGroupItem value="off">{t("common.state.off")}</ToggleGroupItem>
            </ToggleGroup>
          </Field>
          <FieldSeparator />
          <Field orientation="horizontal" data-disabled={replaySet.isPending}>
            <FieldContent>
              <FieldLabel htmlFor="lock-auto-apply">
                {t("cellular.locks.options.autoApply")}
              </FieldLabel>
              <FieldDescription>
                {replaySet.isPending
                  ? t("cellular.shared.saving")
                  : t("cellular.locks.options.autoApplyHint")}
              </FieldDescription>
            </FieldContent>
            <Switch
              id="lock-auto-apply"
              checked={autoApply}
              disabled={replaySet.isPending}
              aria-busy={replaySet.isPending}
              onCheckedChange={(on) =>
                replaySet.mutate(
                  { kind: "auto_apply", value: on ? "on" : "off", title: "" },
                  { onError: (e) => reportFormError(e) },
                )
              }
            />
          </Field>
        </FieldGroup>
      </CardContent>
    </Card>
  );
}
