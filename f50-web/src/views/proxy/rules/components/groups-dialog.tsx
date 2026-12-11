import { ResponsiveDialog } from "@/components/f50/form-dialog";
import { t } from "@/i18n";
import { GroupsSection } from "./groups-section";
import type { RouteGroup } from "../../lib/route-doc";

/** Policy-group & failover editor presented as a modal over the single-source routing editor. */
export function GroupsDialog({
  open,
  onOpenChange,
  groups,
  nodes,
  readOnly = false,
  onChange,
  onRename,
  onRemove,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: RouteGroup[];
  nodes: string[];
  readOnly?: boolean;
  onChange: (groups: RouteGroup[]) => void;
  onRename: (index: number, from: string, to: string) => void;
  onRemove: (index: number) => void;
}) {
  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("proxy.groups.title")}
      size="lg"
    >
      <GroupsSection
        embedded
        groups={groups}
        nodes={nodes}
        readOnly={readOnly}
        onChange={onChange}
        onRename={onRename}
        onRemove={onRemove}
      />
    </ResponsiveDialog>
  );
}
