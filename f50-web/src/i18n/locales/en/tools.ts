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
  capture: {
    title: "Packet capture",
    toolbar: {
      start: "Start capture",
      stop: "Stop capture",
      clear: "Clear",
      filterPlaceholder: "Filter host, path, IP, type…",
      settings: "Settings",
      ca: "CA Cert",
      exportHar: "Export HAR",
      allDevices: "All devices",
      deviceCount: "{count} devices",
    },
    filter: {
      all: "All",
      xhr: "XHR / Fetch",
      js: "JS",
      css: "CSS",
      img: "Img",
      errors: "Errors",
    },
    mode: {
      transparent: "Transparent",
      explicit: "Explicit proxy",
      both: "Transparent + Explicit",
    },
    statusBar: {
      running: "Capturing",
      stopped: "Stopped",
      explicitProxy: "Proxy",
      copiedProxy: "Proxy address copied",
      mitmOn: "HTTPS MITM",
      quicBlocked: "QUIC blocked",
      proxyChained: "Chained via proxy",
      proxyNotChained: "Proxy not chained",
      proxyChainUnknown: "Proxy chain status unknown",
      flows: "{shown} / {total} requests",
      flowsAll: "{total} requests",
      totalSize: "{size} total",
    },
    table: {
      status: "Status",
      method: "Method",
      host: "Host",
      path: "Path",
      clientIp: "Client IP",
      type: "Type",
      size: "Size",
      time: "Time",
      pending: "Pending",
      error: "Error",
      emptyStopped: "Click “Start capture” to inspect LAN HTTP / HTTPS traffic",
      emptyRunning: "Waiting for LAN requests…",
      emptyFiltered: "No requests match the current filter",
    },
    detail: {
      loading: "Loading request details…",
      replay: "Replay",
      replayed: "Request replayed",
      copyCurl: "Copy cURL",
      copiedCurl: "cURL command copied",
      copiedUrl: "URL copied",
      copiedHeaders: "Headers copied",
      copiedBody: "Body copied",
      copyFailed: "Could not copy",
      close: "Close details",
      tabs: {
        headers: "Headers",
        payload: "Payload",
        response: "Response",
        timing: "Timing",
      },
      headers: {
        filterPlaceholder: "Filter header name or value…",
        general: "General",
        responseHeaders: "Response Headers",
        requestHeaders: "Request Headers",
        requestUrl: "Request URL",
        requestMethod: "Request Method",
        statusCode: "Status Code",
        protocol: "Protocol",
        clientIp: "Client IP",
        tlsSni: "TLS SNI",
        tlsAlpn: "TLS ALPN",
        error: "Error",
        copyAll: "Copy all",
        empty: "No headers",
      },
      body: {
        preview: "Preview",
        pretty: "Pretty",
        raw: "Raw",
        hex: "Hex",
        copy: "Copy",
        empty: "No body content",
        binaryNotice: "Binary payload ({size}). Switch to Hex view to inspect.",
        truncated: "Body exceeded capture limit and was truncated.",
        decoded: "Response body was automatically decoded (gzip / deflate / br).",
      },
      timing: {
        startedAt: "Started at",
        duration: "Duration",
        reqSize: "Request size",
        resSize: "Response size",
        state: "State",
        tlsSni: "TLS SNI",
        tlsAlpn: "TLS ALPN",
        scheme: "Scheme",
        error: "Error",
      },
    },
    ca: {
      title: "Root CA Certificate",
      description:
        "To decrypt HTTPS traffic from LAN clients, install and trust this router's Root CA certificate on target devices.",
      ready: "Ready",
      notReady: "Not generated",
      subject: "Subject",
      fingerprint: "SHA-256 Fingerprint",
      expires: "Expires",
      copyFingerprint: "Copy fingerprint",
      copiedFingerprint: "SHA-256 fingerprint copied",
      download: "Download CA (.crt)",
      qrTitle: "Mobile quick access",
      qrHint: "Scan on the same Wi-Fi to open this page and download the cert",
      guideTitle: "Installation & Trust Guide",
      guide: {
        ios: {
          label: "iOS / iPadOS",
          steps:
            "1. Download f50-capture-ca.crt in Safari and allow the configuration profile.\n2. Open Settings → General → VPN & Device Management to install the profile.\n3. Open Settings → General → About → Certificate Trust Settings and enable full trust for F50 Capture CA.",
        },
        macos: {
          label: "macOS",
          steps:
            "1. Double-click f50-capture-ca.crt to import it into Keychain Access.\n2. Locate the certificate in the login or System keychain and double-click it.\n3. Expand Trust and set “When using this certificate” to “Always Trust”.",
        },
        android: {
          label: "Android",
          steps:
            "1. Save f50-capture-ca.crt to the device.\n2. Go to Settings → Security → Encryption & credentials → Install a certificate → CA certificate and select the file.\n3. Note: Android 7+ apps only trust user CAs if allowed by their network_security_config.",
        },
        windows: {
          label: "Windows",
          steps:
            "1. Double-click f50-capture-ca.crt and click “Install Certificate”.\n2. Choose Current User or Local Machine, then select “Place all certificates in the following store”.\n3. Browse and select “Trusted Root Certification Authorities” to finish.",
        },
      },
      regenerate: "Regenerate CA",
      regenerateTitle: "Regenerate Root CA?",
      regenerateDescription:
        "Regenerating the Root CA invalidates certificates previously installed on client devices. You will need to reinstall and re-trust the new certificate.",
      regenerateConfirm: "Regenerate",
      regenerated: "New Root CA generated",
    },
    settings: {
      title: "Capture Settings",
      description:
        "Configure capture mode, target LAN devices, HTTPS decryption, and upstream proxy chaining.",
      mode: "Capture mode",
      modeHint:
        "Transparent mode redirects LAN traffic automatically; explicit mode requires configuring the HTTP proxy on clients.",
      explicitPort: "Explicit proxy port",
      ports: "Transparent capture ports",
      portsHint: "Comma-separated TCP ports, default 80,443",
      targetDevices: "Target LAN devices",
      targetDevicesHint:
        "Select specific devices to capture; leave all unchecked to capture all LAN devices.",
      noClients: "No active LAN devices detected",
      unknownDevice: "Unnamed device",
      manualMacPlaceholder: "Enter MAC manually, e.g. aa:bb:cc:dd:ee:ff",
      addMac: "Add",
      invalidMac: "Enter a valid MAC address (aa:bb:cc:dd:ee:ff)",
      mitmHttps: "HTTPS MITM decryption",
      mitmHttpsDesc:
        "Sign per-host certificates with the Root CA to inspect HTTPS traffic",
      blockQuic: "Block QUIC (UDP 443)",
      blockQuicDesc:
        "Drop HTTP/3 (QUIC) so clients fall back to TCP HTTPS for inspection",
      useProxy: "Chain via f50-proxy",
      useProxyDesc: "Forward captured upstream traffic through f50-proxy",
      followProxyDesc:
        "Automatically route new connections through f50-proxy whenever it’s running",
      hostFilter: "Host filter",
      hostFilterPlaceholder:
        "e.g. api.example.com, .github.com (empty for all hosts)",
      hostFilterHint:
        "Comma-separated hostnames or domain suffixes; leave empty for all.",
      maxFlows: "Max retained flows",
      save: "Save settings",
      saved: "Capture settings saved",
    },
    toast: {
      started: "Capture started",
      stopped: "Capture stopped",
      cleared: "Captured flows cleared",
      harExported: "HAR file exported",
      harEmpty: "No flows to export",
    },
  },
};
export default m;
