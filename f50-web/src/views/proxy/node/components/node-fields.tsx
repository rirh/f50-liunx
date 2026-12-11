import { t } from "@/i18n";
import type { NodeForm, Security } from "../../lib/node-form";
import { SelectField, TextField } from "./fields";

export type Setter = <K extends keyof NodeForm>(key: K) => (value: NodeForm[K]) => void;
type Props = { form: NodeForm; set: Setter };

export function CredentialFields({ form, set }: Props) {
  if (form.protocol === "onlink") {
    return <TextField label={t("proxy.form.field.password")} value={form.password} onChange={set("password")}
      placeholder={t("proxy.form.required")} invalid={!form.password} secret />;
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {form.protocol === "naive" && (
        <TextField label={t("proxy.form.field.username")} value={form.username} onChange={set("username")} placeholder={t("proxy.form.required")} />
      )}
      <TextField label={t("proxy.form.field.password")} value={form.password} onChange={set("password")}
        placeholder={t("proxy.form.required")} invalid={!form.password} secret />
      <TextField label="SNI" value={form.sni} onChange={set("sni")} placeholder={t("proxy.form.ph.sameAsServer")} />
      {form.protocol === "hysteria2" && (
        <TextField label={t("proxy.form.field.hopPorts")} value={form.hopPorts} onChange={set("hopPorts")}
          placeholder={t("proxy.form.ph.hopPorts")} mono />
      )}
    </div>
  );
}

export function SecurityFields({ form, set }: Props) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <SelectField<Security> label={t("proxy.form.field.security")} value={form.security} options={[
        { value: "reality", label: "REALITY" }, { value: "tls", label: "TLS" },
      ]} onChange={set("security")} />
      <TextField label="SNI" value={form.sni} onChange={set("sni")} placeholder={t("proxy.form.ph.sameAsServer")} />
      {form.security === "reality" && (
        <>
          <TextField label={t("proxy.form.field.publicKey")} value={form.publicKey} onChange={set("publicKey")}
            placeholder={t("proxy.form.required")} invalid={!form.publicKey.trim()} mono />
          <TextField label="Short ID" value={form.shortId} onChange={set("shortId")} placeholder={t("proxy.form.optional")} mono />
        </>
      )}
    </div>
  );
}
