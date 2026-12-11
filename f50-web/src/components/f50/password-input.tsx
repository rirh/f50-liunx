import {
  PasswordInput as BasePasswordInput,
  type PasswordInputProps,
} from "@/components/ui/password-input";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

/** Localized OneUI password input with compact router-console sizing by default. */
export function PasswordInput({
  size = "sm",
  strength = false,
  className,
  labels,
  ...props
}: PasswordInputProps) {
  return (
    <BasePasswordInput
      size={size}
      strength={strength}
      className={cn("max-w-none", className)}
      labels={{
        toggle: t("common.password.toggle"),
        strength: t("common.password.strength"),
        weak: t("common.password.weak"),
        fair: t("common.password.fair"),
        good: t("common.password.good"),
        strong: t("common.password.strong"),
        ...labels,
      }}
      {...props}
    />
  );
}
