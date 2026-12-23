import { useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { errorMessage } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  getCardSummary,
  simKeys,
  startSmsWindow,
} from "@/views/cellular/sim/api";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useAtom, useSetAtom } from "jotai";
import {
  BellRingIcon,
  ListFilterIcon,
  PenSquareIcon,
  RefreshCwIcon,
  TerminalSquareIcon,
} from "lucide-react";
import { PushDialog } from "./push-dialog";
import { RemoteDialog } from "./remote-dialog";
import { useConversations, useSyncSms } from "../queries";
import { composeOpenAtom, filterAtom, smsWindowJobIdAtom } from "../store/sms";

/**
 * The list column's header actions, icons only (their names in the tooltip): unread only, sync (automatically uses a
 * fast temporary 4G window when the active SIM does not support 5G SA SMS), Telegram push, SMS remote control,
 * new message.
 */
export function SmsActions() {
  const sync = useSyncSms();
  const conversations = useConversations();
  const cardSummary = useQuery({
    queryKey: simKeys.cardSummary,
    queryFn: getCardSummary,
    staleTime: 30_000,
    retry: false,
  });
  const setCompose = useSetAtom(composeOpenAtom);
  const setWindowJobId = useSetAtom(smsWindowJobIdAtom);
  const [pushOpen, setPushOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [filter, setFilter] = useAtom(filterAtom);
  const unreadOnly = filter === "unread";

  const transport = conversations.data?.pages[0]?.transport;
  const needs4gWindow =
    cardSummary.data?.sa_sms_supported === false || transport?.ready === false;

  const pull4g = useMutation({
    mutationFn: () => startSmsWindow({ hold_seconds: 18 }),
    onSuccess: (res) => {
      setWindowJobId(res.job);
      toast.success(t("sms.transport.temp4gStarted"));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const syncing = sync.isPending || pull4g.isPending;
  const syncTitle = needs4gWindow
    ? t("sms.actions.pull4g")
    : t("sms.actions.sync");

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
        title={syncTitle}
        aria-label={syncTitle}
        disabled={syncing}
        aria-busy={syncing}
        onClick={() => (needs4gWindow ? pull4g.mutate() : sync.mutate())}
      >
        <RefreshCwIcon className={cn(syncing && "animate-spin")} />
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
