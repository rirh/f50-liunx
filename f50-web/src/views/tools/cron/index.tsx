import { useState } from "react";
import { FormDialog } from "@/components/f50/form-dialog";
import { PageHeader } from "@/components/f50/page-header";
import { QueryState } from "@/components/f50/query-state";
import { AnimatedSegmentedTabs } from "@/components/ui/animated-segmented-tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DeleteButton } from "@/components/ui/delete-button";
import { Empty, EmptyDescription, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { errorMessage } from "@/lib/format";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ClockIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  PowerIcon,
  RadioIcon,
  RefreshCwIcon,
} from "lucide-react";
import {
  cronKeys,
  deleteCron,
  listCron,
  runCron,
  saveCron,
  type CronTask,
} from "./api";

type ScheduleMode = "daily" | "hourly" | "weekly" | "custom";
type ActionType = "sms4g" | "custom";

const SMS_WINDOW_RE =
  /^ubus call f50\.card sms_window '\{"hold_seconds":(\d+)\}'$/;

function buildSmsWindowCmd(seconds: number) {
  const clamped = Math.min(300, Math.max(15, Math.round(seconds)));
  return `ubus call f50.card sms_window '{"hold_seconds":${clamped}}'`;
}

function parseSchedule(expr: string): {
  mode: ScheduleMode;
  time: string;
  everyHours: number;
  weekday: string;
} {
  const parts = expr.trim().split(/\s+/);
  if (parts.length === 5) {
    const [min, hour, dom, mon, dow] = parts;
    const m = Number(min);
    const h = Number(hour);
    if (
      Number.isInteger(m) &&
      m >= 0 &&
      m <= 59 &&
      dom === "*" &&
      mon === "*"
    ) {
      if (hour.startsWith("*/") && dow === "*") {
        const step = Number(hour.slice(2));
        if (Number.isInteger(step) && step >= 1 && step <= 23) {
          return { mode: "hourly", time: "04:30", everyHours: step, weekday: "0" };
        }
      }
      if (Number.isInteger(h) && h >= 0 && h <= 23) {
        const time = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
        if (dow === "*") {
          return { mode: "daily", time, everyHours: 6, weekday: "0" };
        }
        if (/^[0-6]$/.test(dow)) {
          return { mode: "weekly", time, everyHours: 6, weekday: dow };
        }
      }
    }
  }
  return { mode: "custom", time: "04:30", everyHours: 6, weekday: "0" };
}

function buildSchedule(
  mode: ScheduleMode,
  time: string,
  everyHours: number,
  weekday: string,
  custom: string,
): string {
  if (mode === "custom") return custom.trim();
  const [hStr = "4", mStr = "30"] = time.split(":");
  const h = Math.min(23, Math.max(0, Number(hStr) || 0));
  const m = Math.min(59, Math.max(0, Number(mStr) || 0));
  if (mode === "daily") return `${m} ${h} * * *`;
  if (mode === "hourly") {
    const step = Math.min(23, Math.max(1, Math.round(everyHours) || 6));
    return `0 */${step} * * *`;
  }
  return `${m} ${h} * * ${weekday}`;
}

export default function CronPage() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: cronKeys.all,
    queryFn: listCron,
  });

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<CronTask | null>(null);
  const [name, setName] = useState("");
  const [mode, setMode] = useState<ScheduleMode>("daily");
  const [time, setTime] = useState("04:30");
  const [everyHours, setEveryHours] = useState(6);
  const [weekday, setWeekday] = useState("0");
  const [customSchedule, setCustomSchedule] = useState("30 4 * * *");
  const [actionType, setActionType] = useState<ActionType>("sms4g");
  const [holdSeconds, setHoldSeconds] = useState(60);
  const [command, setCommand] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [runningId, setRunningId] = useState<string | null>(null);

  const openCreate = () => {
    setEditing(null);
    setName("");
    setMode("daily");
    setTime("04:30");
    setEveryHours(6);
    setWeekday("0");
    setCustomSchedule("30 4 * * *");
    setActionType("sms4g");
    setHoldSeconds(60);
    setCommand("");
    setEnabled(true);
    setDialogOpen(true);
  };

  const openEdit = (task: CronTask) => {
    setEditing(task);
    setName(task.name);
    const parsed = parseSchedule(task.schedule);
    setMode(parsed.mode);
    setTime(parsed.time);
    setEveryHours(parsed.everyHours);
    setWeekday(parsed.weekday);
    setCustomSchedule(task.schedule);
    const smsMatch = SMS_WINDOW_RE.exec(task.command.trim());
    if (smsMatch) {
      setActionType("sms4g");
      setHoldSeconds(Number(smsMatch[1]) || 60);
      setCommand(task.command);
    } else {
      setActionType("custom");
      setHoldSeconds(60);
      setCommand(task.command);
    }
    setEnabled(task.enabled);
    setDialogOpen(true);
  };

  const saveMut = useMutation({
    mutationFn: saveCron,
    onSuccess: (next) => {
      qc.setQueryData(cronKeys.all, next);
      setDialogOpen(false);
      toast.success(t("tools.cron.actions.saved"));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const toggleMut = useMutation({
    mutationFn: (task: CronTask) =>
      saveCron({
        id: task.id,
        name: task.name,
        schedule: task.schedule,
        command: task.command,
        enabled: !task.enabled,
      }),
    onSuccess: (next) => {
      qc.setQueryData(cronKeys.all, next);
      toast.success(t("tools.cron.actions.toggled"));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const deleteMut = useMutation({
    mutationFn: deleteCron,
    onSuccess: (next) => {
      qc.setQueryData(cronKeys.all, next);
      toast.success(t("tools.cron.actions.deleted"));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const runMut = useMutation({
    mutationFn: runCron,
    onMutate: (id) => setRunningId(id),
    onSuccess: (res) => {
      const code = res.exit_code ?? -1;
      if (code === 0) {
        toast.success(t("tools.cron.actions.ranOk", { code }));
      } else {
        toast.error(t("tools.cron.actions.ranFail", { code }));
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
    onSettled: () => setRunningId(null),
  });

  const addPreset = (preset: {
    name: string;
    schedule: string;
    command: string;
  }) => {
    saveMut.mutate(
      { ...preset, enabled: true },
      {
        onSuccess: (next) => {
          qc.setQueryData(cronKeys.all, next);
          toast.success(t("tools.cron.presets.added"));
        },
      },
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const finalSchedule = buildSchedule(
      mode,
      time,
      everyHours,
      weekday,
      customSchedule,
    );
    const finalCommand =
      actionType === "sms4g" ? buildSmsWindowCmd(holdSeconds) : command.trim();
    if (!name.trim() || !finalSchedule || !finalCommand) return;
    saveMut.mutate({
      id: editing?.id,
      name: name.trim(),
      schedule: finalSchedule,
      command: finalCommand,
      enabled,
    });
  };

  const tasks = q.data?.tasks ?? [];
  const enabledCount = tasks.filter((x) => x.enabled).length;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("tools.cron.page.title")}
        description={t("tools.cron.page.description")}
        actions={
          <div className="flex items-center gap-2">
            {q.data && (
              <Badge variant={q.data.running ? "secondary" : "destructive"}>
                {q.data.running
                  ? t("tools.cron.status.running")
                  : t("tools.cron.status.stopped")}
              </Badge>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => void q.refetch()}
              disabled={q.isFetching}
            >
              <RefreshCwIcon
                className={q.isFetching ? "animate-spin" : undefined}
                data-icon="inline-start"
              />
              {t("common.action.refresh")}
            </Button>
            <Button size="sm" onClick={openCreate}>
              <PlusIcon data-icon="inline-start" />
              {t("tools.cron.actions.add")}
            </Button>
          </div>
        }
      />

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">
            {t("tools.cron.presets.title")}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            disabled={saveMut.isPending}
            onClick={() =>
              addPreset({
                name: t("tools.cron.presets.smsWindowName"),
                schedule: "30 4 * * *",
                command: buildSmsWindowCmd(60),
              })
            }
            className="flex items-start gap-3 rounded-xl bg-muted/60 p-3.5 text-left transition-colors hover:bg-muted disabled:opacity-50"
          >
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <RadioIcon className="size-4" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium">
                {t("tools.cron.presets.smsWindow")}
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {t("tools.cron.presets.smsWindowDesc")}
              </div>
            </div>
          </button>

          <button
            type="button"
            disabled={saveMut.isPending}
            onClick={() =>
              addPreset({
                name: t("tools.cron.presets.rebootName"),
                schedule: "0 4 * * 0",
                command: "sync && reboot",
              })
            }
            className="flex items-start gap-3 rounded-xl bg-muted/60 p-3.5 text-left transition-colors hover:bg-muted disabled:opacity-50"
          >
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <PowerIcon className="size-4" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium">
                {t("tools.cron.presets.reboot")}
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {t("tools.cron.presets.rebootDesc")}
              </div>
            </div>
          </button>
        </CardContent>
      </Card>

      <QueryState query={q}>
        {() => (
          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <div>
                <CardTitle className="text-base">
                  {t("tools.cron.page.title")}
                </CardTitle>
                <CardDescription>
                  {t("tools.cron.status.count", {
                    enabled: enabledCount,
                    total: tasks.length,
                  })}
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent>
              {tasks.length === 0 ? (
                <Empty className="py-10">
                  <ClockIcon className="size-8 text-muted-foreground" />
                  <EmptyTitle>{t("tools.cron.empty.title")}</EmptyTitle>
                  <EmptyDescription>
                    {t("tools.cron.empty.description")}
                  </EmptyDescription>
                </Empty>
              ) : (
                <div className="divide-y divide-border">
                  {tasks.map((task) => (
                    <div
                      key={task.id}
                      className="flex flex-col gap-3 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium">
                            {task.name}
                          </span>
                          <Badge variant="outline" className="font-mono text-xs">
                            {task.schedule}
                          </Badge>
                        </div>
                        <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                          {task.command}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Switch
                          checked={task.enabled}
                          disabled={toggleMut.isPending}
                          onCheckedChange={() => toggleMut.mutate(task)}
                          aria-label={task.name}
                        />
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          title={t("tools.cron.actions.run")}
                          aria-label={t("tools.cron.actions.run")}
                          disabled={runningId === task.id}
                          onClick={() => runMut.mutate(task.id)}
                        >
                          <PlayIcon className="size-4" />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          title={t("tools.cron.actions.edit")}
                          aria-label={t("tools.cron.actions.edit")}
                          onClick={() => openEdit(task)}
                        >
                          <PencilIcon className="size-4" />
                        </Button>
                        <DeleteButton
                          labels={{
                            trigger: t("tools.cron.actions.delete"),
                            confirm: t("tools.cron.actions.confirmDelete"),
                            cancel: t("common.action.cancel"),
                            deleted: t("tools.cron.actions.deleted"),
                          }}
                          onConfirm={() => deleteMut.mutateAsync(task.id).then(() => {})}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </QueryState>

      <FormDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={
          editing ? t("tools.cron.actions.edit") : t("tools.cron.actions.add")
        }
        formId="cron-form"
        pending={saveMut.isPending}
        submitText={t("tools.cron.form.save")}
      >
        <form id="cron-form" onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cron-name">{t("tools.cron.form.name")}</Label>
            <Input
              id="cron-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("tools.cron.form.namePlaceholder")}
              maxLength={64}
              required
            />
          </div>

          <div className="flex flex-col gap-2">
            <Label>{t("tools.cron.form.mode")}</Label>
            <AnimatedSegmentedTabs
              label={t("tools.cron.form.mode")}
              value={mode}
              onValueChange={(v) => setMode(v as ScheduleMode)}
              options={[
                { value: "daily", label: t("tools.cron.form.modeDaily") },
                { value: "hourly", label: t("tools.cron.form.modeHourly") },
                { value: "weekly", label: t("tools.cron.form.modeWeekly") },
                { value: "custom", label: t("tools.cron.form.modeCustom") },
              ]}
            />
          </div>

          {(mode === "daily" || mode === "weekly") && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cron-time">{t("tools.cron.form.time")}</Label>
                <Input
                  id="cron-time"
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  required
                />
              </div>
              {mode === "weekly" && (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="cron-dow">
                    {t("tools.cron.form.weekday")}
                  </Label>
                  <select
                    id="cron-dow"
                    value={weekday}
                    onChange={(e) => setWeekday(e.target.value)}
                    className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                  >
                    {(["0", "1", "2", "3", "4", "5", "6"] as const).map((d) => (
                      <option key={d} value={d}>
                        {t(`tools.cron.form.weekdays.d${d}`)}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {mode === "hourly" && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cron-hours">
                {t("tools.cron.form.everyHours")}
              </Label>
              <Input
                id="cron-hours"
                type="number"
                min={1}
                max={23}
                value={everyHours}
                onChange={(e) => setEveryHours(Number(e.target.value) || 1)}
              />
            </div>
          )}

          {mode === "custom" && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cron-expr">
                {t("tools.cron.form.schedule")}
              </Label>
              <Input
                id="cron-expr"
                value={customSchedule}
                onChange={(e) => setCustomSchedule(e.target.value)}
                placeholder="30 4 * * *"
                className="font-mono"
                required
              />
              <p className="text-xs text-muted-foreground">
                {t("tools.cron.form.scheduleHint")}
              </p>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <Label>{t("tools.cron.form.actionType")}</Label>
            <AnimatedSegmentedTabs
              label={t("tools.cron.form.actionType")}
              value={actionType}
              onValueChange={(v) => setActionType(v as ActionType)}
              options={[
                { value: "sms4g", label: t("tools.cron.form.actionSms4g") },
                { value: "custom", label: t("tools.cron.form.actionCustom") },
              ]}
            />
          </div>

          {actionType === "sms4g" ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cron-hold">
                {t("tools.cron.form.holdSeconds")}
              </Label>
              <Input
                id="cron-hold"
                type="number"
                min={15}
                max={300}
                value={holdSeconds}
                onChange={(e) => setHoldSeconds(Number(e.target.value) || 60)}
              />
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cron-cmd">{t("tools.cron.form.command")}</Label>
              <Input
                id="cron-cmd"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder={t("tools.cron.form.commandPlaceholder")}
                className="font-mono"
                maxLength={512}
                required
              />
            </div>
          )}

          <div className="flex items-center justify-between rounded-lg bg-muted/50 px-3 py-2">
            <Label htmlFor="cron-enabled" className="cursor-pointer">
              {t("tools.cron.form.enabled")}
            </Label>
            <Switch
              id="cron-enabled"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>
        </form>
      </FormDialog>
    </div>
  );
}
