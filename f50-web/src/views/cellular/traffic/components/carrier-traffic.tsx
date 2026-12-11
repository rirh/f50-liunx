import { useState } from "react";
import { FormDialog } from "@/components/f50/form-dialog";
import { KvList } from "@/components/f50/kv-list";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { errorMessage, formatBytes, formatTime } from "@/lib/format";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquareIcon } from "lucide-react";
import { toast } from "@/components/ui/toast";
import { getCarrierTraffic, queryCarrierTraffic, trafficKeys } from "../api";

function formatAllowance(bytes: number) {
  const gb = bytes / 1024 ** 3;
  return gb >= 1024 ? `${gb.toFixed(2)} GB` : formatBytes(bytes, 2);
}

export function CarrierTraffic() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [number, setNumber] = useState("");
  const [code, setCode] = useState("");
  const query = useQuery({
    queryKey: trafficKeys.carrier,
    queryFn: getCarrierTraffic,
    refetchInterval: ({ state }) => (state.data?.pending ? 3_000 : false),
  });
  const ask = useMutation({
    mutationFn: queryCarrierTraffic,
    onSuccess: async () => {
      setOpen(false);
      await qc.invalidateQueries({ queryKey: trafficKeys.carrier });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const status = query.data;
  const reading = status?.reading;
  return (
    <section className="flex flex-col gap-2 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">
          {t(
            reading?.general
              ? "cellular.traffic.carrier.general"
              : "cellular.traffic.carrier.title",
          )}
        </h3>
        <Button
          variant="outline"
          size="sm"
          disabled={!status || status.pending || ask.isPending}
          onClick={() => {
            setNumber(status?.preset?.number ?? "");
            setCode(status?.preset?.code ?? "");
            setOpen(true);
          }}
        >
          <MessageSquareIcon data-icon="inline-start" />
          {t("cellular.traffic.carrier.query")}
        </Button>
      </div>
      {reading && (
        <KvList
          dense
          items={[
            ...[
              { label: t("cellular.traffic.carrier.total"), bytes: reading.total },
              { label: t("cellular.traffic.carrier.used"), bytes: reading.used },
              {
                label: t("cellular.traffic.carrier.remaining"),
                bytes: reading.remaining,
              },
              {
                label: t("cellular.traffic.carrier.generalRemaining"),
                bytes: reading.general_remaining,
              },
              {
                label: t("cellular.traffic.carrier.carriedOver"),
                bytes: reading.carried_over,
              },
              {
                label: t("cellular.traffic.carrier.exclusiveRemaining"),
                bytes: reading.exclusive_remaining,
              },
            ].flatMap(({ label, bytes }) =>
              bytes == null ? [] : [{ label, value: formatAllowance(bytes) }],
            ),
            {
              label: t("cellular.traffic.carrier.receivedAt"),
              value: formatTime(reading.at),
            },
          ]}
        />
      )}
      <div aria-live="polite" className="text-xs">
        {status?.pending ? (
          <p className="text-muted-foreground">
            {t("cellular.traffic.carrier.pending")}
          </p>
        ) : status?.error || query.isError ? (
          <p className="text-destructive">
            {status?.error ?? errorMessage(query.error)}
          </p>
        ) : status && !reading ? (
          <p className="text-muted-foreground">
            {t("cellular.traffic.carrier.empty")}
          </p>
        ) : null}
      </div>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={t("cellular.traffic.carrier.query")}
        description={t("cellular.traffic.carrier.description")}
        formId="carrier-traffic-query"
        pending={ask.isPending}
        dirty={!!number.trim() && !!code.trim()}
        submitText={t("cellular.traffic.carrier.send")}
      >
        <form
          id="carrier-traffic-query"
          className="grid grid-cols-2 gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            ask.mutate({ number: number.trim(), code: code.trim() });
          }}
        >
          <Field>
            <FieldLabel htmlFor="carrier-traffic-number">
              {t("cellular.traffic.carrier.number")}
            </FieldLabel>
            <Input
              id="carrier-traffic-number"
              inputMode="tel"
              required
              maxLength={21}
              value={number}
              onChange={(event) => setNumber(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="carrier-traffic-code">
              {t("cellular.traffic.carrier.code")}
            </FieldLabel>
            <Input
              id="carrier-traffic-code"
              required
              maxLength={20}
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </Field>
        </form>
      </FormDialog>
    </section>
  );
}
