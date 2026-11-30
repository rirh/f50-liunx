import { ResponsiveDialog } from "@/components/f50/form-dialog";
import { Group, Row } from "@/components/f50/grouped-list";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { formatBytes } from "@/lib/format";
import type { ConnectedClient } from "../types";
import { clientDuration, totalClientTraffic } from "../utils";

export function ClientDetailsDialog({
  client,
  onClose,
}: {
  client: ConnectedClient;
  onClose: () => void;
}) {
  return (
    <ResponsiveDialog
      open
      size="sm"
      onOpenChange={(open) => !open && onClose()}
      title={t("system.overview.clients.details.title")}
      description={<span className="break-all">{client.host || client.mac}</span>}
      footer={
        <Button type="button" variant="outline" onClick={onClose}>
          {t("common.action.close")}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <Group>
          <Row label={t("system.overview.clients.details.connection")}>
            {t(`system.overview.clients.connection.${client.connection}`)}
          </Row>
          <Row label={t("system.overview.clients.col.ip")} mono wrap>
            {client.ip}
          </Row>
          <Row label="MAC" mono wrap>
            {client.mac}
          </Row>
          <Row label={t("system.overview.clients.col.connected")}>
            {clientDuration(client.conn_min)}
          </Row>
          {client.signal != null && (
            <Row label={t("system.overview.clients.col.signal")}>
              {`${client.signal} dBm`}
            </Row>
          )}
        </Group>
        <Group>
          <Row label={t("system.overview.clients.traffic.title")}>
            {formatBytes(totalClientTraffic(client))}
          </Row>
          <Row label={t("common.action.upload")}>
            {formatBytes(client.traffic?.upload_bytes)}
          </Row>
          <Row label={t("common.action.download")}>
            {formatBytes(client.traffic?.download_bytes)}
          </Row>
        </Group>
      </div>
    </ResponsiveDialog>
  );
}
