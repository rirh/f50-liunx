import { t } from "@/i18n";
import {
  type NodeForm,
  SHADOWTLS_VERSIONS,
  SS_METHODS,
  STREAM_TRANSPORTS,
  type Security,
  VLESS_TRANSPORTS,
} from "../../lib/node-form";
import { SelectField, TextField } from "./fields";

export type Setter = <K extends keyof NodeForm>(
  key: K,
) => (value: NodeForm[K]) => void;
type Props = { form: NodeForm; set: Setter };

const VLESS_FLOWS = [
  { value: "__none__", label: "None" },
  { value: "xtls-rprx-vision", label: "xtls-rprx-vision" },
  { value: "xtls-rprx-vision-udp443", label: "xtls-rprx-vision-udp443" },
];

export function CredentialFields({ form, set }: Props) {
  if (form.protocol === "vless") {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={t("proxy.form.field.uuid")}
          value={form.password}
          onChange={set("password")}
          placeholder={t("proxy.form.required")}
          invalid={!form.password.trim()}
          secret
          mono
        />
        {form.transport === "tcp" && (
          <SelectField
            label={t("proxy.form.field.flow")}
            value={form.flow || "__none__"}
            options={VLESS_FLOWS}
            onChange={(v) => set("flow")(v === "__none__" ? "" : v)}
          />
        )}
      </div>
    );
  }

  if (form.protocol === "vmess") {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={t("proxy.form.field.uuid")}
          value={form.password}
          onChange={set("password")}
          placeholder={t("proxy.form.required")}
          invalid={!form.password.trim()}
          secret
          mono
        />
      </div>
    );
  }

  if (form.protocol === "onlink" || form.protocol === "trojan") {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={t("proxy.form.field.password")}
          value={form.password}
          onChange={set("password")}
          placeholder={t("proxy.form.required")}
          invalid={!form.password}
          secret
        />
      </div>
    );
  }

  if (form.protocol === "ss") {
    const methodOptions = SS_METHODS.some((m) => m.value === form.method)
      ? SS_METHODS
      : [...SS_METHODS, { value: form.method, label: form.method }];
    const needsPassword = form.method !== "none" && form.method !== "plain";
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label={t("proxy.form.field.method")}
          value={form.method || "aes-256-gcm"}
          options={methodOptions}
          onChange={set("method")}
        />
        <TextField
          label={t("proxy.form.field.password")}
          value={form.password}
          onChange={set("password")}
          placeholder={
            needsPassword ? t("proxy.form.required") : t("proxy.form.optional")
          }
          invalid={needsPassword && !form.password}
          secret
        />
      </div>
    );
  }

  if (form.protocol === "wireguard") {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={t("proxy.form.field.privateKey")}
          value={form.password}
          onChange={set("password")}
          placeholder={t("proxy.form.ph.base64Key")}
          invalid={!form.password.trim()}
          secret
          mono
        />
        <TextField
          label={t("proxy.form.field.peerPublicKey")}
          value={form.publicKey}
          onChange={set("publicKey")}
          placeholder={t("proxy.form.ph.base64Key")}
          invalid={!form.publicKey.trim()}
          mono
        />
        <TextField
          label={t("proxy.form.field.address")}
          value={form.address}
          onChange={set("address")}
          placeholder="10.0.0.2/32"
          invalid={!form.address.trim()}
          mono
          className="sm:col-span-2"
        />
      </div>
    );
  }

  if (form.protocol === "tuic") {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={t("proxy.form.field.uuid")}
          value={form.username}
          onChange={set("username")}
          placeholder={t("proxy.form.required")}
          invalid={!form.username.trim()}
          mono
        />
        <TextField
          label={t("proxy.form.field.password")}
          value={form.password}
          onChange={set("password")}
          placeholder={t("proxy.form.optional")}
          secret
        />
        <TextField
          label="SNI"
          value={form.sni}
          onChange={set("sni")}
          placeholder={t("proxy.form.ph.sameAsServer")}
        />
      </div>
    );
  }

  if (form.protocol === "shadowtls") {
    const needsPassword = form.version !== "1";
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label={t("proxy.form.field.version")}
          value={form.version || "3"}
          options={SHADOWTLS_VERSIONS}
          onChange={set("version")}
        />
        <TextField
          label={t("proxy.form.field.password")}
          value={form.password}
          onChange={set("password")}
          placeholder={
            needsPassword ? t("proxy.form.required") : t("proxy.form.optional")
          }
          invalid={needsPassword && !form.password}
          secret
        />
        <TextField
          label="SNI"
          value={form.sni}
          onChange={set("sni")}
          placeholder={t("proxy.form.ph.sameAsServer")}
        />
      </div>
    );
  }

  if (form.protocol === "http") {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField<Security>
          label={t("proxy.form.field.security")}
          value={form.security === "tls" ? "tls" : "none"}
          options={[
            { value: "none", label: "HTTP" },
            { value: "tls", label: "HTTPS (TLS)" },
          ]}
          onChange={(v) => {
            set("security")(v);
            if (v === "tls" && form.port === "8080") set("port")("443");
            if (v === "none" && form.port === "443") set("port")("8080");
          }}
        />
        {form.security === "tls" && (
          <TextField
            label="SNI"
            value={form.sni}
            onChange={set("sni")}
            placeholder={t("proxy.form.ph.sameAsServer")}
          />
        )}
        <TextField
          label={t("proxy.form.field.username")}
          value={form.username}
          onChange={set("username")}
          placeholder={t("proxy.form.optional")}
        />
        <TextField
          label={t("proxy.form.field.password")}
          value={form.password}
          onChange={set("password")}
          placeholder={t("proxy.form.optional")}
          secret
        />
      </div>
    );
  }

  if (form.protocol === "socks5") {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={t("proxy.form.field.username")}
          value={form.username}
          onChange={set("username")}
          placeholder={t("proxy.form.optional")}
          invalid={Boolean(form.password && !form.username)}
        />
        <TextField
          label={t("proxy.form.field.password")}
          value={form.password}
          onChange={set("password")}
          placeholder={t("proxy.form.optional")}
          invalid={Boolean(form.username && !form.password)}
          secret
        />
      </div>
    );
  }

  if (form.protocol === "ssh") {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={t("proxy.form.field.username")}
          value={form.username}
          onChange={set("username")}
          placeholder={t("proxy.form.required")}
          invalid={!form.username.trim()}
        />
        <TextField
          label={t("proxy.form.field.password")}
          value={form.password}
          onChange={set("password")}
          placeholder={
            form.hasPrivateKey
              ? t("proxy.form.optional")
              : t("proxy.form.required")
          }
          invalid={!form.password && !form.hasPrivateKey}
          secret
        />
      </div>
    );
  }

  if (form.protocol === "hysteria") {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={t("proxy.form.field.password")}
          value={form.password}
          onChange={set("password")}
          placeholder={t("proxy.form.optional")}
          secret
        />
        <TextField
          label="SNI"
          value={form.sni}
          onChange={set("sni")}
          placeholder={t("proxy.form.ph.sameAsServer")}
        />
      </div>
    );
  }

  // naive, anytls, hysteria2
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {form.protocol === "naive" && (
        <TextField
          label={t("proxy.form.field.username")}
          value={form.username}
          onChange={set("username")}
          placeholder={t("proxy.form.required")}
          invalid={!form.username || form.username.includes(":")}
        />
      )}
      <TextField
        label={t("proxy.form.field.password")}
        value={form.password}
        onChange={set("password")}
        placeholder={t("proxy.form.required")}
        invalid={!form.password}
        secret
      />
      <TextField
        label="SNI"
        value={form.sni}
        onChange={set("sni")}
        placeholder={t("proxy.form.ph.sameAsServer")}
      />
      {form.protocol === "hysteria2" && (
        <TextField
          label={t("proxy.form.field.hopPorts")}
          value={form.hopPorts}
          onChange={set("hopPorts")}
          placeholder={t("proxy.form.ph.hopPorts")}
          mono
        />
      )}
    </div>
  );
}

export function SecurityFields({ form, set }: Props) {
  const isOnLink = form.protocol === "onlink";
  const isVmess = form.protocol === "vmess";
  const transports =
    form.protocol === "vless" ? VLESS_TRANSPORTS : STREAM_TRANSPORTS;
  const transportOptions = transports.some((o) => o.value === form.transport)
    ? transports
    : [...transports, { value: form.transport, label: form.transport }];

  const securityOptions: { value: Security; label: string }[] = isOnLink
    ? [
        { value: "reality", label: "REALITY" },
        { value: "tls", label: "TLS" },
      ]
    : isVmess
      ? [
          { value: "tls", label: "TLS" },
          { value: "none", label: t("proxy.form.securityNone") },
        ]
      : [
          { value: "reality", label: "REALITY" },
          { value: "tls", label: "TLS" },
          { value: "none", label: t("proxy.form.securityNone") },
        ];

  const showTransport = !isOnLink;
  const showStreamExtra = showTransport && form.transport !== "tcp";
  const showSni = form.security === "tls" || form.security === "reality";

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {showTransport && (
        <SelectField
          label={t("proxy.node.transport")}
          value={form.transport || "tcp"}
          options={transportOptions}
          onChange={set("transport")}
        />
      )}
      <SelectField<Security>
        label={t("proxy.form.field.security")}
        value={form.security}
        options={securityOptions}
        onChange={set("security")}
      />
      {isOnLink && (
        <>
          <TextField
            label={t("proxy.form.field.quicPort")}
            value={form.quicPort}
            onChange={(v) => set("quicPort")(v.replace(/\D/g, ""))}
            placeholder="1–65535"
            inputMode="numeric"
          />
          <TextField
            label="QUIC SNI"
            value={form.quicSni}
            onChange={set("quicSni")}
            placeholder="node.example.com"
          />
          <p className="text-xs text-muted-foreground sm:col-span-2">
            {t("proxy.node.onlinkQUIC")}
          </p>
        </>
      )}
      {showSni && (
        <TextField
          label="SNI"
          value={form.sni}
          onChange={set("sni")}
          placeholder={t("proxy.form.ph.sameAsServer")}
        />
      )}
      {form.security === "reality" && !isVmess && (
        <>
          <TextField
            label={t("proxy.form.field.publicKey")}
            value={form.publicKey}
            onChange={set("publicKey")}
            placeholder={t("proxy.form.required")}
            invalid={!form.publicKey.trim()}
            mono
          />
          <TextField
            label="Short ID"
            value={form.shortId}
            onChange={set("shortId")}
            placeholder={t("proxy.form.optional")}
            mono
          />
        </>
      )}
      {showStreamExtra && (
        <>
          <TextField
            label={
              form.transport === "grpc"
                ? t("proxy.form.field.serviceName")
                : t("proxy.form.field.path")
            }
            value={form.path}
            onChange={set("path")}
            placeholder={
              form.transport === "grpc"
                ? t("proxy.form.ph.serviceName")
                : t("proxy.form.ph.path")
            }
            mono
          />
          <TextField
            label="Host"
            value={form.host}
            onChange={set("host")}
            placeholder={t("proxy.form.optional")}
          />
        </>
      )}
    </div>
  );
}
