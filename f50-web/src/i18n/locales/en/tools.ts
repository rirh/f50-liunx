import type { Messages } from "../zh";

const m: Messages["tools"] = {
  shell: {
    title: "Shell",
    status: {
      connecting: "Connecting…",
      live: "{shell} · root",
      retrying: "Connection lost, retrying…",
      ended: "Ended (exit code {code})",
      endedPlain: "Ended",
      failed: "Cannot open a shell: {error}",
    },
    action: {
      restart: "New session",
      close: "End session",
      paste: "Paste",
    },
    note: {
      skipped: "{count} bytes of output skipped",
      ended: "The session has ended. Press Enter for a new one",
      closedElsewhere: "The session was ended elsewhere",
    },
  },
  at: {
    page: {
      title: "AT terminal",
    },
    class: {
      scan: {
        title: "Network scan",
        detail:
          "Takes minutes and holds the control channel the whole time; it runs as a background job (up to 3 minutes).",
      },
      nv: {
        title: "Write NV settings",
        detail:
          "Changes settings the modem keeps in NV (network mode, NR mode, EN-DC, band or cell lock); they stay after a restart.",
      },
      radio: {
        title: "Radio / connection",
        detail:
          "Affects the radio, the data connection or the modem itself (CFUN, SFUN, CGATT, CGACT, COPS=n, ATD…); the connection may drop.",
      },
      apn: {
        title: "Data profile",
        detail:
          "Changes the saved data profiles (CGDCONT, CGAUTH); internet access may be affected.",
      },
      sim: {
        title: "SIM PIN",
        detail:
          "Touches the SIM PIN (CLCK, CPWD, CPIN); too many wrong PINs lock the SIM card.",
      },
    },
    error: {
      ascii:
        "An AT command is one line of printable ASCII starting with AT, at most 512 bytes",
      chaining: "Chaining commands with “;” is not allowed",
      wedges: "Refused: this command hangs the AT port until a restart",
      simSelection:
        "Refused: this command switches the SIM card or the data route; use the SIM page",
      timeout:
        "The modem did not answer in time; the command may still be running, so check before resending",
      busy: "A long AT command is still running in the background (job {job}); wait for it to finish",
    },
    form: {
      label: "AT command",
      send: "Send",
      history: "{count} commands this boot",
      history_one: "{count} command this boot",
      historyLoading: "loading history",
      historyNote: "PINs and passwords are never written to the history",
      timeout: "Answer timeout",
      timeoutHint:
        "1–60 seconds, empty for the default 8; over 15 runs as a background job",
      seconds: "s",
      quick: "Common commands",
      commandRequired: "Enter an AT command",
      commandMax: "At most {max} characters",
      commandAscii: "Printable ASCII characters only",
      commandPrefix: "The command must start with AT",
      timeoutRange: "1–60 seconds; leave empty for the default 8",
    },
    log: {
      resend: "Confirmed, sending again",
      jobStarted: "Long command, moved to background job {job}",
      needsConfirm: "Needs confirming before it is sent ({reason})",
      refused: "Refused: {message}",
      jobCancelled: "Background job cancelled",
      jobUnfinished: "Background job did not finish",
      sendCancelled: "Sending cancelled",
    },
    confirm: {
      title: "Confirmation needed",
      send: "Send anyway",
    },
    output: {
      count: "{count} entries",
      count_one: "{count} entry",
      empty:
        "Type an AT command and press Enter, e.g. AT+CSQ; commands that change settings ask first",
      waiting: "waiting for the answer",
      jobRunning: "background job {job} running",
      copied: "Output copied",
      copyFailed: "Could not copy",
    },
  },
  jobs: {
    page: {
      title: "Background jobs",
      description:
        "Long operations such as sending SMS, long AT commands and updates run in the background; they are kept until the device restarts.",
    },
    list: {
      running: "{count} running",
      running_one: "{count} running",
      emptyTitle: "No jobs",
      emptyDescription: "No background jobs since this boot.",
    },
    kind: {
      at: "AT command",
      sms: "SMS",
      wifi: "Wi-Fi client",
      radio: "Radio",
    },
    method: {
      atSend: "Send AT command",
      smsSend: "Send SMS",
      wifiJoin: "Join Wi-Fi",
      wifiLeave: "Leave Wi-Fi",
      wifiScan: "Scan Wi-Fi",
    },
    cancel: {
      requested: "Asked the job to stop",
      title: "Stop job",
      description: "Stop “{name}” ({id})? Work already done is not undone.",
    },
    field: {
      action: "Action",
      method: "Method",
      kind: "Type",
      state: "State",
      cancellable: "Can stop",
      started: "Started",
      finished: "Finished",
      duration: "Duration",
    },
    detail: {
      title: "Job details",
      inProgress: "In progress",
      error: "Error ({code})",
      result: "Result",
      log: "Log (tail)",
      noLog: "No log",
    },
    table: {
      notCancellable: "Cannot stop",
    },
  },
  cron: {
    page: {
      title: "Scheduled tasks",
      description:
        "Manage OpenWrt crontab schedules, including automatic 4G SMS pull windows and custom commands.",
    },
    status: {
      running: "Cron running",
      stopped: "Cron stopped",
      count: "{enabled} / {total} enabled",
    },
    presets: {
      title: "Quick presets",
      smsWindow: "Daily 04:30 4G SMS sync",
      smsWindowDesc: "Pull queued SMS on 4G then automatically return to 5G SA",
      smsWindowName: "Scheduled 4G SMS sync",
      reboot: "Weekly Sunday 04:00 reboot",
      rebootDesc: "Periodically refresh memory and modem session",
      rebootName: "Weekly reboot",
      added: "Preset task added",
    },
    actions: {
      add: "New task",
      edit: "Edit task",
      run: "Run now",
      delete: "Delete",
      confirmDelete: "Confirm",
      deleted: "Task deleted",
      saved: "Task saved",
      toggled: "Task updated",
      ranOk: "Task finished (exit {code})",
      ranFail: "Task failed (exit {code})",
    },
    empty: {
      title: "No scheduled tasks",
      description: "Add a quick preset above or create a new schedule.",
    },
    form: {
      name: "Task name",
      namePlaceholder: "e.g. Nightly 4G SMS sync",
      mode: "Frequency",
      modeDaily: "Daily",
      modeHourly: "Every N hours",
      modeWeekly: "Weekly",
      modeCustom: "Custom Cron",
      time: "Run time (HH:MM)",
      everyHours: "Interval (hours)",
      weekday: "Day of week",
      schedule: "Cron expression (min hour dom mon dow)",
      scheduleHint: "Standard 5-field crontab, e.g. 30 4 * * * for daily at 04:30",
      actionType: "Action",
      actionSms4g: "4G SMS sync window",
      actionCustom: "Custom command",
      holdSeconds: "4G hold seconds",
      command: "Command",
      commandPlaceholder: "e.g. ubus call f50.card sms_window '{\"hold_seconds\":60}'",
      enabled: "Enable task",
      save: "Save",
      weekdays: {
        d0: "Sun",
        d1: "Mon",
        d2: "Tue",
        d3: "Wed",
        d4: "Thu",
        d5: "Fri",
        d6: "Sat",
      },
    },
  },
};
export default m;
