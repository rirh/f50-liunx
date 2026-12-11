import { useState } from "react";
import { PageHeader } from "@/components/f50/page-header";
import { QueryState } from "@/components/f50/query-state";
import { AnimatedSegmentedTabs } from "@/components/ui/animated-segmented-tabs";
import { t } from "@/i18n";
import { useQuery } from "@tanstack/react-query";
import { getCardDetails, getSim, simKeys } from "./api";
import { CardOverview } from "./components/card-overview";
import { ImeiCard } from "./components/imei-card";
import { PlanCard } from "./components/plan-card";
import { CardRadioCard } from "./components/radio-card";
import { RenewalCard } from "./components/renewal-card";
import { SlotCard } from "./components/slot-card";

type SimTab = "plan" | "hardware";

export default function SimPage() {
  const [tab, setTab] = useState<SimTab>("plan");

  const query = useQuery({
    queryKey: simKeys.get,
    queryFn: getSim,
    refetchInterval: 10_000,
  });
  const cardQuery = useQuery({
    queryKey: simKeys.card,
    queryFn: getCardDetails,
    refetchInterval: ({ state }) => {
      const d = state.data;
      if (!d) return false;
      const waitingCmd =
        d.last_command &&
        !d.last_command.error &&
        !d.last_reply &&
        Date.now() / 1000 - d.last_command.at < 300;
      return d.plan.send_job ||
        d.last_command?.send_job ||
        d.plan.pending ||
        waitingCmd
        ? 4_000
        : false;
    },
  });

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t("cellular.sim.title")} />
      <QueryState query={query} skeletonRows={8}>
        {(sim) => (
          <div className="flex flex-col gap-4">
            {cardQuery.data && <CardOverview card={cardQuery.data} />}

            <AnimatedSegmentedTabs
              label={t("cellular.sim.title")}
              value={tab}
              onValueChange={setTab}
              options={[
                { value: "plan", label: t("cellular.sim.tabs.plan") },
                { value: "hardware", label: t("cellular.sim.tabs.hardware") },
              ]}
            />

            {tab === "plan" ? (
              cardQuery.data ? (
                <div className="grid items-start gap-4 lg:grid-cols-2">
                  <PlanCard card={cardQuery.data} />
                  <RenewalCard card={cardQuery.data} />
                </div>
              ) : (
                <QueryState query={cardQuery} skeletonRows={6}>
                  {(card) => (
                    <div className="grid items-start gap-4 lg:grid-cols-2">
                      <PlanCard card={card} />
                      <RenewalCard card={card} />
                    </div>
                  )}
                </QueryState>
              )
            ) : (
              <div className="grid items-start gap-4 lg:grid-cols-2">
                <SlotCard key={sim.default} sim={sim} />
                <CardRadioCard sim={sim} />
                <ImeiCard sim={sim} card={cardQuery.data} />
              </div>
            )}
          </div>
        )}
      </QueryState>
    </div>
  );
}
