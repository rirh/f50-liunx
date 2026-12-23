/** `f50.sim` and `f50.card` reply shapes. */

export type SimState = "absent" | "ready" | "locked";

/** `f50.sim get`. */
export interface SimStatus {
  /** The slot this boot uses. */
  active: 1 | 2;
  /** The slot the next boot will use. */
  default: 1 | 2;
  slot2_supported: boolean;
  /** False on the F50: a selection applies at the next boot. */
  live_switch: boolean;
  reboot_required: boolean;
  /** The card in use's own account (`AT+CPIN?`), null before the first check. */
  state: SimState | null;
  /** Each card's radio setting, SIM1 then SIM2; both off is the persistent airplane mode. */
  radio: { enabled: [boolean, boolean]; all_off: boolean };
  /** A radio sequence is running. */
  busy: boolean;
}

/** The result of the `f50.sim select` job. */
export interface SelectResult {
  active: 1 | 2;
  default: 1 | 2;
  reboot_required: boolean;
}

export type CardSlot = "1" | "2" | "all";

/** `f50.sim card`: a job when the card in use has to follow now. */
export interface CardReply {
  saved: true;
  job?: string;
  applies?: string;
}

export interface CarrierMeta {
  code: "cmcc" | "cucc" | "ctcc" | "cbn" | "unknown";
  name: string;
  is_iot: boolean;
  iccid_year: number | null;
  plan_sms_number: string;
  plan_sms_code: string;
}

export type BillingCycle =
  | "none"
  | "monthly"
  | "quarterly"
  | "halfyearly"
  | "yearly"
  | "custom_days"
  | "custom";

export interface CardProfile {
  alias: string;
  preset: string;
  activated_at: string;
  plan_name: string;
  plan_price: string;
  billing_cycle: BillingCycle | string;
  cycle_days?: number;
  expires_at: string;
  remind_days: number;
  plan_sms_number?: string;
  plan_sms_code?: string;
  renew_url: string;
  renew_note: string;
  renew_sms_number: string;
  renew_sms_code: string;
  bound_imei?: string;
  auto_apply_imei?: boolean;
  sa_sms_supported?: boolean | null;
  sa_sms_reason?: string;
  notes: string;
}

export type RemindRepeat = "once" | "daily";
export type AutoRenewTrigger = "before_expiry" | "monthly_day" | "fixed_date";

export interface RenewalSchedule {
  tg_remind: boolean;
  remind_repeat: RemindRepeat | string;
  remind_time: string;
  last_remind_date?: string | null;
  last_remind_at?: number | null;
  last_remind_error?: string | null;
  auto_renew: boolean;
  auto_renew_trigger: AutoRenewTrigger | string;
  auto_renew_days_before: number;
  auto_renew_day: number;
  auto_renew_date: string;
  auto_renew_time: string;
  auto_renew_sms_window: boolean;
  auto_renew_notify_tg: boolean;
  last_auto_renew_period?: string | null;
  last_auto_renew_at?: number | null;
  last_auto_renew_ok?: boolean | null;
  last_auto_renew_error?: string | null;
}

export interface DetectedCommand {
  label: string;
  number: string;
  code: string;
  sensitive?: boolean;
}

export interface PlanReply {
  at: number;
  peer: string;
  text: string;
  detected_plan: string | null;
  detected_expires_at: string | null;
  detected_price?: string | null;
  detected_cycle?: string | null;
  detected_renew_sms_number?: string | null;
  detected_renew_sms_code?: string | null;
  detected_url?: string | null;
  detected_resources?: string[];
  detected_commands?: DetectedCommand[];
}

export interface CommandRecord {
  send_job?: string | null;
  error?: string | null;
  label: string;
  number: string;
  code: string;
  at: number;
}

export interface ReplyRecord {
  peer: string;
  text: string;
  at: number;
}

export interface RenewalEntry {
  id: string;
  date: string;
  amount: string;
  new_expires_at: string;
  method: string;
  note: string;
}

/** `f50.card get`. */
export interface SimCardDetails {
  card_key: string;
  identity_ready?: boolean;
  slot: number | null;
  iccid: string | null;
  imsi: string | null;
  imei: string | null;
  msisdn: string | null;
  msisdn_src: string | null;
  carrier: CarrierMeta;
  first_seen_at: number;
  profile: CardProfile;
  schedule?: RenewalSchedule;
  telegram_ready?: boolean;
  plan: {
    reply: PlanReply | null;
    asked_at: number | null;
    pending: boolean;
    send_job?: string | null;
    error: string | null;
  };
  last_command: CommandRecord | null;
  last_reply: ReplyRecord | null;
  renewals: RenewalEntry[];
  job?: string;
}

/** `f50.card summary` (Read access). */
export interface SimCardSummary {
  alias: string;
  preset: string;
  plan_name: string;
  plan_price: string;
  activated_at: string;
  expires_at: string;
  remind_days: number;
  bound_imei?: string;
  auto_apply_imei?: boolean;
  sa_sms_supported?: boolean | null;
  sa_sms_reason?: string;
  first_seen_at: number;
}
