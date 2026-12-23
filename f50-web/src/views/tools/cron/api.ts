import { f50 } from "@/lib/ubus";

export interface CronTask {
  id: string;
  name: string;
  schedule: string;
  command: string;
  enabled: boolean;
}

export interface CronList {
  running: boolean;
  tasks: CronTask[];
}

export interface CronRunResult {
  id: string;
  exit_code: number | null;
  output: string;
}

export const cronKeys = {
  all: ["tools", "cron"] as const,
};

export const listCron = () => f50<CronList>("f50.cron", "list");

export const saveCron = (task: {
  id?: string;
  name: string;
  schedule: string;
  command: string;
  enabled?: boolean;
}) => f50<CronList>("f50.cron", "save", task);

export const deleteCron = (id: string) =>
  f50<CronList>("f50.cron", "delete", { id });

export const runCron = (id: string) =>
  f50<CronRunResult>("f50.cron", "run", { id });
