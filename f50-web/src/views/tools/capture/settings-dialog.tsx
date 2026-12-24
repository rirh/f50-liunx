import { useMemo, useState } from "react";
import { PendingButton } from "@/components/f50/pending-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n";
import { errorMessage } from "@/lib/format";
import { getClients, systemKeys } from "@/views/system/overview/api";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PlusIcon, XIcon } from "lucide-react";
import { toast } from "@/components/ui/toast";
import {
  type CaptureConfigPatch,
  type CaptureMode,
  type CaptureStatus,
  captureConfigSet,
} from "./api";

const MAC_RE = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;
const normalizeMac = (mac: string) =>
  mac.trim().toLowerCase().replace(/-/g, ":");

interface LanClient {
  mac: string;
  name: string | null;
  ip: string | null;
}

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: CaptureStatus | undefined;
  onSaved: (next: CaptureStatus) => void;
}

export function SettingsDialog({
  open,
  onOpenChange,
  status,
  onSaved,
}: SettingsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <SettingsDialogBody
          status={status}
          onClose={() => onOpenChange(false)}
          onSaved={onSaved}
        />
      )}
    </Dialog>
  );
}

function SettingsDialogBody({
  status,
  onClose,
  onSaved,
}: {
  status: CaptureStatus | undefined;
  onClose: () => void;
  onSaved: (next: CaptureStatus) => void;
}) {
  const [mode, setMode] = useState<CaptureMode>(status?.mode ?? "transparent");
  const [explicitPort, setExplicitPort] = useState(
    String(status?.explicit_port || 8888),
  );
  const [ports, setPorts] = useState(
    status?.ports?.length ? status.ports.join(",") : "80,443",
  );
  const [selectedMacs, setSelectedMacs] = useState<string[]>(() =>
    (status?.target_macs ?? []).map(normalizeMac).filter(Boolean),
  );
  const [manualMac, setManualMac] = useState("");
  const [mitmHttps, setMitmHttps] = useState(status?.mitm_https ?? true);
  const [blockQuic, setBlockQuic] = useState(status?.block_quic ?? true);
  const [useProxy, setUseProxy] = useState(status?.use_proxy ?? false);
  const [hostFilter, setHostFilter] = useState(status?.host_filter ?? "");
  const [maxFlows, setMaxFlows] = useState(String(status?.max_flows || 500));

  const clientsQuery = useQuery({
    queryKey: systemKeys.clients,
    queryFn: getClients,
  });

  const clients = useMemo<LanClient[]>(() => {
    const map = new Map<string, LanClient>();
    for (const l of clientsQuery.data?.leases ?? []) {
      const mac = normalizeMac(l.mac);
      map.set(mac, { mac, name: l.host, ip: l.ip });
    }
    for (const s of clientsQuery.data?.wifi ?? []) {
      const mac = normalizeMac(s.mac);
      const prev = map.get(mac);
      map.set(mac, {
        mac,
        name: prev?.name ?? s.host,
        ip: prev?.ip ?? s.ip,
      });
    }
    return [...map.values()];
  }, [clientsQuery.data]);

  const knownMacSet = useMemo(
    () => new Set(clients.map((c) => c.mac)),
    [clients],
  );
  const extraMacs = selectedMacs.filter((m) => !knownMacSet.has(m));

  const normalizedManual = normalizeMac(manualMac);
  const manualValid =
    MAC_RE.test(normalizedManual) && !selectedMacs.includes(normalizedManual);

  const toggleMac = (mac: string, checked: boolean) => {
    setSelectedMacs((prev) =>
      checked
        ? prev.includes(mac)
          ? prev
          : [...prev, mac]
        : prev.filter((m) => m !== mac),
    );
  };

  const addManualMac = () => {
    if (!manualValid) return;
    setSelectedMacs((prev) => [...prev, normalizedManual]);
    setManualMac("");
  };

  const saveMutation = useMutation({
    mutationFn: (patch: CaptureConfigPatch) => captureConfigSet(patch),
    onSuccess: (next) => {
      onSaved(next);
      toast.success(t("tools.capture.settings.saved"));
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const handleSave = () => {
    const parsedExplicitPort = Number.parseInt(explicitPort, 10);
    const parsedMaxFlows = Number.parseInt(maxFlows, 10);
    const patch: CaptureConfigPatch = {
      mode,
      explicit_port: Number.isFinite(parsedExplicitPort)
        ? parsedExplicitPort
        : 8888,
      ports: ports.trim() || "80,443",
      target_macs: selectedMacs.join(","),
      mitm_https: mitmHttps,
      block_quic: blockQuic,
      use_proxy: useProxy,
      host_filter: hostFilter.trim(),
      max_flows: Number.isFinite(parsedMaxFlows) ? parsedMaxFlows : 500,
    };
    saveMutation.mutate(patch);
  };

  return (
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("tools.capture.settings.title")}</DialogTitle>
          <DialogDescription>
            {t("tools.capture.settings.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="capture-mode">
                {t("tools.capture.settings.mode")}
              </Label>
              <Select
                value={mode}
                onValueChange={(v) => setMode(v as CaptureMode)}
              >
                <SelectTrigger id="capture-mode" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="transparent">
                    {t("tools.capture.mode.transparent")}
                  </SelectItem>
                  <SelectItem value="explicit">
                    {t("tools.capture.mode.explicit")}
                  </SelectItem>
                  <SelectItem value="both">
                    {t("tools.capture.mode.both")}
                  </SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                {t("tools.capture.settings.modeHint")}
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="capture-explicit-port">
                {t("tools.capture.settings.explicitPort")}
              </Label>
              <Input
                id="capture-explicit-port"
                type="number"
                min={1024}
                max={65535}
                value={explicitPort}
                onChange={(e) => setExplicitPort(e.target.value)}
                disabled={mode === "transparent"}
                className="font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="capture-ports">
                {t("tools.capture.settings.ports")}
              </Label>
              <Input
                id="capture-ports"
                value={ports}
                onChange={(e) => setPorts(e.target.value)}
                placeholder="80,443"
                disabled={mode === "explicit"}
                className="font-mono text-xs"
              />
              <p className="text-[11px] text-muted-foreground">
                {t("tools.capture.settings.portsHint")}
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="capture-max-flows">
                {t("tools.capture.settings.maxFlows")}
              </Label>
              <Input
                id="capture-max-flows"
                type="number"
                min={50}
                max={5000}
                value={maxFlows}
                onChange={(e) => setMaxFlows(e.target.value)}
                className="font-mono text-xs"
              />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-col gap-0.5">
              <Label>{t("tools.capture.settings.targetDevices")}</Label>
              <p className="text-[11px] text-muted-foreground">
                {t("tools.capture.settings.targetDevicesHint")}
              </p>
            </div>

            {clients.length > 0 ? (
              <ul className="max-h-40 divide-y divide-border overflow-y-auto rounded-xl border border-border bg-muted/40">
                {clients.map((c) => {
                  const checked = selectedMacs.includes(c.mac);
                  return (
                    <li key={c.mac}>
                      <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/60">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(v) => toggleMac(c.mac, v === true)}
                        />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-xs font-medium">
                            {c.name || t("tools.capture.settings.unknownDevice")}
                          </span>
                          <span className="truncate font-mono text-[11px] text-muted-foreground tabular-nums">
                            {[c.ip, c.mac].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="rounded-xl bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                {t("tools.capture.settings.noClients")}
              </p>
            )}

            {extraMacs.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {extraMacs.map((mac) => (
                  <Badge
                    key={mac}
                    variant="secondary"
                    className="gap-1 font-mono text-[11px]"
                  >
                    {mac}
                    <button
                      type="button"
                      onClick={() => toggleMac(mac, false)}
                      className="rounded-full p-0.5 hover:bg-foreground/10"
                      aria-label={`Remove ${mac}`}
                    >
                      <XIcon className="size-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}

            <div className="flex gap-2">
              <Input
                value={manualMac}
                onChange={(e) => setManualMac(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addManualMac();
                  }
                }}
                placeholder={t("tools.capture.settings.manualMacPlaceholder")}
                aria-invalid={
                  (!!manualMac.trim() && !MAC_RE.test(normalizedManual)) ||
                  undefined
                }
                spellCheck={false}
                autoCapitalize="off"
                className="font-mono text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!manualValid}
                onClick={addManualMac}
              >
                <PlusIcon className="size-3.5" />
                {t("tools.capture.settings.addMac")}
              </Button>
            </div>
            {manualMac.trim() && !MAC_RE.test(normalizedManual) && (
              <p className="text-[11px] text-destructive">
                {t("tools.capture.settings.invalidMac")}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-3 rounded-2xl bg-muted/40 p-3.5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex flex-col">
                <span className="text-xs font-medium">
                  {t("tools.capture.settings.mitmHttps")}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {t("tools.capture.settings.mitmHttpsDesc")}
                </span>
              </div>
              <Switch
                size="sm"
                checked={mitmHttps}
                onCheckedChange={setMitmHttps}
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="flex flex-col">
                <span className="text-xs font-medium">
                  {t("tools.capture.settings.blockQuic")}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {t("tools.capture.settings.blockQuicDesc")}
                </span>
              </div>
              <Switch
                size="sm"
                checked={blockQuic}
                onCheckedChange={setBlockQuic}
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="flex flex-col">
                <span className="text-xs font-medium">
                  {t("tools.capture.settings.useProxy")}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {status?.proxy_chained === undefined
                    ? t("tools.capture.settings.useProxyDesc")
                    : t("tools.capture.settings.followProxyDesc")}
                </span>
              </div>
              <Switch
                size="sm"
                checked={useProxy}
                onCheckedChange={setUseProxy}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="capture-host-filter">
              {t("tools.capture.settings.hostFilter")}
            </Label>
            <Input
              id="capture-host-filter"
              value={hostFilter}
              onChange={(e) => setHostFilter(e.target.value)}
              placeholder={t("tools.capture.settings.hostFilterPlaceholder")}
              className="font-mono text-xs"
            />
            <p className="text-[11px] text-muted-foreground">
              {t("tools.capture.settings.hostFilterHint")}
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onClose}
          >
            {t("common.action.cancel")}
          </Button>
          <PendingButton
            type="button"
            size="sm"
            pending={saveMutation.isPending}
            onClick={handleSave}
          >
            {t("tools.capture.settings.save")}
          </PendingButton>
        </DialogFooter>
      </DialogContent>
  );
}
