import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { errorMessage } from "@/lib/format";
import { cn } from "@/lib/utils";
import { startSmsWindow } from "@/views/cellular/sim/api";
import { useMutation } from "@tanstack/react-query";
import { useAtom, useSetAtom } from "jotai";
import {
  BellRingIcon,
  ClockIcon,
  ListFilterIcon,
  PenSquareIcon,
  RadioIcon,
  RefreshCwIcon,
  TerminalSquareIcon,
} from "lucide-react";
import { PushDialog } from "./push-dialog";
import { RemoteDialog } from "./remote-dialog";
import { useSyncSms } from "../queries";
import { composeOpenAtom, filterAtom, smsWindowJobIdAtom } from "../store/sms";

/**
 * The list column's header actions, icons only (their names in the tooltip): unread only, sync, temporary 4G pull,
 * scheduled sync, Telegram push, SMS remote control, new message.
 */
export function SmsActions() {
  const sync = useSyncSms();
  const setCompose = useSetAtom(composeOpenAtom);
  const setWindowJobId = useSetAtom(smsWindowJobIdAtom);
  const [pushOpen, setPushOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [filter, setFilter] = useAtom(filterAtom);
  const unreadOnly = filter === "unread";

  const pull4g = useMutation({
    mutationFn: () => startSmsWindow({ hold_seconds: 60 }),
    onSuccess: (res) => {
      setWindowJobId(res.job);
      toast.success(t("sms.transport.temp4gStarted"));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div className="flex shrink-0 items-center">
      <Button
        variant="ghost"
        size="icon-sm"
        className={cn(
          "rounded-full",
          unreadOnly &&
            "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
        )}
        title={t("sms.list.unread")}
        aria-label={t("sms.list.unread")}
        aria-pressed={unreadOnly}
        onClick={() => setFilter(unreadOnly ? "all" : "unread")}
      >
        <ListFilterIcon />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="rounded-full"
        title={t("sms.actions.sync")}
        aria-label={t("sms.actions.sync")}
        disabled={sync.isPending}
        aria-busy={sync.isPending}
        onClick={() => sync.mutate()}
      >
        <RefreshCwIcon className={cn(sync.isPending && "animate-spin")} />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="rounded-full"
        title={t("sms.actions.pull4g")}
        aria-label={t("sms.actions.pull4g")}
        disabled={pull4g.isPending}
        aria-busy={pull4g.isPending}
        onClick={() => pull4g.mutate()}
      >
        <RadioIcon className={cn(pull4g.isPending && "animate-pulse")} />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="rounded-full"
        title={t("sms.actions.schedule")}
        aria-label={t("sms.actions.schedule")}
        asChild
      >
        <Link to="/tools/cron">
          <ClockIcon />
        </Link>
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="rounded-full"
        title={t("sms.actions.push")}
        aria-label={t("sms.actions.push")}
        onClick={() => setPushOpen(true)}
      >
        <BellRingIcon />
      </Button>
      <PushDialog open={pushOpen} onOpenChange={setPushOpen} />
      <Button
        variant="ghost"
        size="icon-sm"
        className="rounded-full"
        title={t("sms.remote.title")}
        aria-label={t("sms.remote.title")}
        onClick={() => setRemoteOpen(true)}
      >
        <TerminalSquareIcon />
      </Button>
      <RemoteDialog open={remoteOpen} onOpenChange={setRemoteOpen} />
      <Button
        variant="ghost"
        size="icon-sm"
        className="rounded-full text-primary hover:text-primary"
        title={t("sms.actions.new")}
        aria-label={t("sms.actions.new")}
        onClick={() => setCompose(true)}
      >
        <PenSquareIcon />
      </Button>
    </div>
  );
}
