import type { CardProfile, RenewalSchedule } from "./types";

export const DEFAULT_SCHEDULE: RenewalSchedule = {
  tg_remind: false,
  remind_repeat: "once",
  remind_time: "09:00",
  auto_renew: false,
  auto_renew_trigger: "before_expiry",
  auto_renew_days_before: 1,
  auto_renew_day: 1,
  auto_renew_date: "",
  auto_renew_time: "09:00",
  auto_renew_sms_window: true,
  auto_renew_notify_tg: true,
};

export interface QuickSmsCommand {
  id: string;
  label: string;
  number: string;
  code: string;
  sensitive?: boolean;
}

export interface CardPreset {
  id: string;
  label: string;
  defaults: Partial<CardProfile>;
  commands: QuickSmsCommand[];
}

export const CARD_PRESETS: CardPreset[] = [
  {
    id: "cmcc",
    label: "中国移动",
    defaults: {
      preset: "cmcc",
      billing_cycle: "monthly",
      remind_days: 7,
      plan_sms_number: "10086",
      plan_sms_code: "CXTC",
      renew_url: "https://shop.10086.cn/",
      renew_sms_number: "10086",
    },
    commands: [
      { id: "plan", label: "查套餐", number: "10086", code: "CXTC" },
      { id: "subs", label: "已订业务", number: "10086", code: "0000" },
      { id: "traffic", label: "查流量", number: "10086", code: "CXLL" },
      { id: "balance", label: "查话费", number: "10086", code: "CXYE" },
    ],
  },
  {
    id: "cucc",
    label: "中国联通",
    defaults: {
      preset: "cucc",
      billing_cycle: "monthly",
      remind_days: 7,
      plan_sms_number: "10010",
      plan_sms_code: "CXTC",
      renew_url: "https://upay.10010.com/",
      renew_sms_number: "10010",
    },
    commands: [
      { id: "plan", label: "查套餐", number: "10010", code: "CXTC" },
      { id: "traffic", label: "查流量", number: "10010", code: "CXLL" },
      { id: "balance", label: "查话费", number: "10010", code: "CXHF" },
    ],
  },
  {
    id: "ctcc",
    label: "中国电信",
    defaults: {
      preset: "ctcc",
      billing_cycle: "monthly",
      remind_days: 7,
      plan_sms_number: "10001",
      plan_sms_code: "108",
      renew_url: "https://www.189.cn/",
      renew_sms_number: "10001",
    },
    commands: [
      { id: "plan", label: "查套餐", number: "10001", code: "108" },
      { id: "balance", label: "查余额", number: "10001", code: "102" },
    ],
  },
  {
    id: "cbn",
    label: "中国广电",
    defaults: {
      preset: "cbn",
      billing_cycle: "monthly",
      remind_days: 7,
      plan_sms_number: "10099",
      plan_sms_code: "CXTC",
      renew_sms_number: "10099",
    },
    commands: [
      { id: "plan", label: "查套餐", number: "10099", code: "CXTC" },
      { id: "traffic", label: "查流量", number: "10099", code: "CXLL" },
      { id: "balance", label: "查话费", number: "10099", code: "CXYE" },
    ],
  },
  {
    id: "iot",
    label: "物联网卡 / 第三方卡",
    defaults: {
      preset: "iot",
      billing_cycle: "monthly",
      remind_days: 5,
      plan_sms_number: "",
      plan_sms_code: "",
    },
    commands: [],
  },
];

export function commandsForCard(
  presetId: string,
  carrierCode: string,
): QuickSmsCommand[] {
  const normalized = presetId === "bj_cmcc_surfing" ? "cmcc" : presetId;
  const byPreset = CARD_PRESETS.find((p) => p.id === normalized);
  if (byPreset) return byPreset.commands;
  const byCarrier = CARD_PRESETS.find((p) => p.id === carrierCode);
  return byCarrier?.commands ?? [];
}

export function daysUntil(dateStr: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split("-").map(Number);
  const target = new Date(y, m - 1, d);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

export function daysSince(dateStr: string): number | null {
  const diff = daysUntil(dateStr);
  return diff == null ? null : Math.max(0, -diff);
}

export function isSafeHttpUrl(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  if ([...s].some((c) => c <= " " || c.charCodeAt(0) === 0x7f)) return false;
  return /^https?:\/\/[^/\s]+/i.test(s);
}

export function addCycleToDate(
  dateStr: string,
  cycle: string,
  cycleDays?: number,
): string {
  if (cycle === "none") return "";
  const base = /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
    ? new Date(
        Number(dateStr.slice(0, 4)),
        Number(dateStr.slice(5, 7)) - 1,
        Number(dateStr.slice(8, 10)),
      )
    : new Date();
  const next = new Date(base);
  if (cycle === "yearly") next.setFullYear(next.getFullYear() + 1);
  else if (cycle === "halfyearly") next.setMonth(next.getMonth() + 6);
  else if (cycle === "quarterly") next.setMonth(next.getMonth() + 3);
  else if (cycle === "custom_days" && cycleDays && cycleDays > 0)
    next.setDate(next.getDate() + cycleDays);
  else next.setMonth(next.getMonth() + 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`;
}

export function formatAmount(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  return /^\d+(\.\d+)?$/.test(s) ? `¥${s}` : s;
}

function maskMiddle(v: string, head: number, tail: number, stars?: number): string {
  if (v.length <= head + tail) {
    if (v.length <= 2) return "*".repeat(v.length);
    return `${v[0]}${"*".repeat(v.length - 2)}${v[v.length - 1]}`;
  }
  const count = stars ?? v.length - head - tail;
  return `${v.slice(0, head)}${"*".repeat(count)}${v.slice(-tail)}`;
}

export function maskPhone(raw: string): string {
  const s = raw.trim();
  const local = /^\+86(\d{11})$/.exec(s);
  return local ? `+86 ${maskMiddle(local[1], 3, 4, 4)}` : maskMiddle(s, 3, 4, 4);
}

export function maskIccid(raw: string): string {
  const s = raw.trim();
  return maskMiddle(s, 6, 4, 4);
}
