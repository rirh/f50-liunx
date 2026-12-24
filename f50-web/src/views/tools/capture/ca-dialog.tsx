import { useState } from "react";
import { PendingButton } from "@/components/f50/pending-button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { t } from "@/i18n";
import { copyText } from "@/lib/clipboard";
import { errorMessage } from "@/lib/format";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CopyIcon,
  DownloadIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "@/components/ui/toast";
import { captureCaGet, captureCaRegenerate, captureKeys } from "./api";
import { downloadBlob } from "./har";

const PLATFORMS = ["ios", "macos", "android", "windows"] as const;

interface CaDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  caReady: boolean;
  onChanged?: () => void;
}

export function CaDialog({
  open,
  onOpenChange,
  caReady,
  onChanged,
}: CaDialogProps) {
  const qc = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const caQuery = useQuery({
    queryKey: captureKeys.ca,
    queryFn: captureCaGet,
    enabled: open,
  });

  const regen = useMutation({
    mutationFn: captureCaRegenerate,
    onSuccess: (next) => {
      qc.setQueryData(captureKeys.ca, next);
      void qc.invalidateQueries({ queryKey: captureKeys.status });
      onChanged?.();
      toast.success(t("tools.capture.ca.regenerated"));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const ca = caQuery.data;
  const pageUrl =
    typeof window !== "undefined" ? window.location.href : "";

  const handleDownload = () => {
    if (!ca?.cert_pem) return;
    downloadBlob(
      ca.cert_pem,
      "f50-capture-ca.crt",
      "application/x-x509-ca-cert",
    );
  };

  const handleCopyFingerprint = () => {
    if (!ca?.fingerprint_sha256) return;
    void copyText(ca.fingerprint_sha256).then(
      () => toast.success(t("tools.capture.ca.copiedFingerprint")),
      () => toast.error(t("tools.capture.detail.copyFailed")),
    );
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {caReady || !!ca?.cert_pem ? (
                <ShieldCheckIcon className="size-4 text-emerald-500" />
              ) : (
                <ShieldAlertIcon className="size-4 text-amber-500" />
              )}
              <span>{t("tools.capture.ca.title")}</span>
              <Badge
                variant={caReady || !!ca?.cert_pem ? "secondary" : "destructive"}
                className="ml-1"
              >
                {caReady || !!ca?.cert_pem
                  ? t("tools.capture.ca.ready")
                  : t("tools.capture.ca.notReady")}
              </Badge>
            </DialogTitle>
            <DialogDescription>
              {t("tools.capture.ca.description")}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-4">
            {caQuery.isLoading ? (
              <div className="flex flex-col gap-2">
                <Skeleton className="h-5 w-48" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-5 w-40" />
              </div>
            ) : caQuery.isError ? (
              <p className="rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {errorMessage(caQuery.error)}
              </p>
            ) : ca ? (
              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
                <div className="flex min-w-0 flex-col gap-2.5 rounded-2xl bg-muted/50 p-3.5 text-xs">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-muted-foreground">
                      {t("tools.capture.ca.subject")}
                    </span>
                    <span className="font-mono break-all text-foreground">
                      {ca.subject || "—"}
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">
                        {t("tools.capture.ca.fingerprint")}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={handleCopyFingerprint}
                      >
                        <CopyIcon className="size-3" />
                        {t("tools.capture.ca.copyFingerprint")}
                      </Button>
                    </div>
                    <span className="font-mono break-all text-[11px] text-foreground">
                      {ca.fingerprint_sha256 || "—"}
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-muted-foreground">
                      {t("tools.capture.ca.expires")}
                    </span>
                    <span className="font-mono text-foreground">
                      {ca.not_after || "—"}
                    </span>
                  </div>
                  <div className="pt-1">
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleDownload}
                      disabled={!ca.cert_pem}
                    >
                      <DownloadIcon className="size-3.5" />
                      {t("tools.capture.ca.download")}
                    </Button>
                  </div>
                </div>

                {pageUrl && (
                  <div className="flex flex-col items-center justify-center gap-1.5 rounded-2xl bg-muted/50 p-3.5 text-center">
                    <span className="text-xs font-medium">
                      {t("tools.capture.ca.qrTitle")}
                    </span>
                    <div className="rounded-xl bg-white p-2">
                      <QRCodeSVG value={pageUrl} size={112} level="M" />
                    </div>
                    <span className="max-w-32 text-[11px] leading-tight text-muted-foreground">
                      {t("tools.capture.ca.qrHint")}
                    </span>
                  </div>
                )}
              </div>
            ) : null}

            <div className="flex flex-col gap-2">
              <h4 className="text-xs font-semibold text-foreground">
                {t("tools.capture.ca.guideTitle")}
              </h4>
              <Tabs defaultValue="ios" className="w-full">
                <TabsList variant="line" className="w-full justify-start border-b border-border pb-1">
                  {PLATFORMS.map((p) => (
                    <TabsTrigger key={p} value={p} className="flex-none px-2.5 text-xs">
                      {t(`tools.capture.ca.guide.${p}.label`)}
                    </TabsTrigger>
                  ))}
                </TabsList>
                {PLATFORMS.map((p) => (
                  <TabsContent key={p} value={p} className="pt-2">
                    <pre className="whitespace-pre-wrap rounded-xl bg-muted/50 p-3 font-sans text-xs leading-relaxed text-foreground">
                      {t(`tools.capture.ca.guide.${p}.steps`)}
                    </pre>
                  </TabsContent>
                ))}
              </Tabs>
            </div>
          </div>

          <DialogFooter className="sm:justify-between">
            <PendingButton
              type="button"
              variant="destructive"
              size="sm"
              pending={regen.isPending}
              onClick={() => setConfirmOpen(true)}
            >
              <RefreshCwIcon className="size-3.5" />
              {t("tools.capture.ca.regenerate")}
            </PendingButton>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
            >
              {t("common.action.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("tools.capture.ca.regenerateTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("tools.capture.ca.regenerateDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.action.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirmOpen(false);
                regen.mutate();
              }}
            >
              {t("tools.capture.ca.regenerateConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
