import type { JobStarted } from "@/lib/jobs";
import { f50 } from "@/lib/ubus";
import type {
  CardProfile,
  CardReply,
  CardSlot,
  RenewalSchedule,
  SimCardDetails,
  SimCardSummary,
  SimStatus,
} from "./types";

export const simKeys = {
  get: ["cellular", "sim"] as const,
  card: ["cellular", "card"] as const,
  cardSummary: ["cellular", "card", "summary"] as const,
};

export const getSim = () => f50<SimStatus>("f50.sim", "get");
export const selectSlot = (slot: 1 | 2) =>
  f50<JobStarted>("f50.sim", "select", { slot });
export const setCardRadio = (slot: CardSlot, on: boolean) =>
  f50<CardReply>("f50.sim", "card", { slot, radio: on ? "on" : "off" });
export const setImei = ({ slot, imei }: { slot: 1 | 2; imei: string }) =>
  f50<JobStarted>("f50.modem", "set_imei", { slot, imei });

export const getCardDetails = () => f50<SimCardDetails>("f50.card", "get");
export const getCardSummary = () =>
  f50<SimCardSummary | null>("f50.card", "summary");
export const setCardProfile = (
  args: Partial<Omit<CardProfile, "sa_sms_supported">> & {
    card_key?: string;
    sa_sms_supported?: "auto" | "yes" | "no" | boolean | null;
  },
) => {
  const { sa_sms_supported, ...rest } = args;
  const payload: Record<string, unknown> = { ...rest };
  if (sa_sms_supported !== undefined) {
    payload.sa_sms_supported =
      sa_sms_supported === true
        ? "yes"
        : sa_sms_supported === false
          ? "no"
          : sa_sms_supported === null
            ? "auto"
            : sa_sms_supported;
  }
  return f50<SimCardDetails>("f50.card", "set_profile", payload);
};

export type ScheduleUpdate = Partial<RenewalSchedule> & {
  card_key?: string;
  remind_days?: number;
  renew_sms_number?: string;
  renew_sms_code?: string;
  renew_url?: string;
  renew_note?: string;
};

export const setCardSchedule = (args: ScheduleUpdate) =>
  f50<SimCardDetails>("f50.card", "set_schedule", args);
export const testCardRemind = () =>
  f50<SimCardDetails>("f50.card", "test_remind");
export const runCardRenewal = () =>
  f50<SimCardDetails>("f50.card", "run_renewal");

export const queryCardPlan = (args?: { number?: string; code?: string }) =>
  f50<SimCardDetails>("f50.card", "query_plan", args ?? {});
export const parseCardFromSms = () =>
  f50<SimCardDetails>("f50.card", "parse_sms");
export const sendCardCommand = (args: {
  number: string;
  code: string;
  label?: string;
}) => f50<SimCardDetails>("f50.card", "send_command", args);
export const addCardRenewal = (args: {
  card_key?: string;
  date: string;
  amount?: string;
  new_expires_at?: string;
  method?: string;
  note?: string;
}) => f50<SimCardDetails>("f50.card", "add_renewal", args);
export const deleteCardRenewal = (args: { card_key?: string; id: string }) =>
  f50<SimCardDetails>("f50.card", "delete_renewal", args);
export const startSmsWindow = (args?: {
  hold_seconds?: number;
  number?: string;
  code?: string;
  label?: string;
  wait_reply?: boolean;
}) => f50<JobStarted>("f50.card", "sms_window", args ?? {});
