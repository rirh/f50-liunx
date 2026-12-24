import type { Messages } from "../zh";

const m: Messages["sms"] = {
  page: {
    title: "SMS",
    description:
      "Send and receive text messages; the list refreshes every 15 seconds.",
    pickTitle: "Pick a conversation",
    pickDescription:
      "Pick a conversation on the left to read it, or click “New message”.",
  },
  transport: {
    title: "The modem reports all SMS paths unavailable",
    available: "The modem reports an available SMS path",
    uncertain: "No SMS path confirmed yet",
    stale: "SMS path sample is out of date",
    pending: "Waiting for a modem SMS path sample",
    legacy: "Limited SMS diagnostics on this device version",
    legacyDetail:
      "Legacy readings show IMS registration {ims}, CS {cs}, NAS {nas}. This version omits the IMS SMS mask and full NAS readings.",
    sample: "View diagnostics · sampled at {time}",
    description: "SMS over IMS {ims} · CS/SGs {cs} · 5G NAS SMS {nas}",
    readings:
      "IMS registration {reg}, functionality mask {mask}, CS registration {cs}. NAS network availability {available}, device permission {allowed}.",
    up: "up",
    down: "down",
    unknown: "unknown",
    temp4gBtn: "Pull via 4G",
    temp4gTitle: "Temporary 4G SMS window",
    temp4gStarted: "Switching to 4G to pull SMS; will auto-restore",
    temp4gDone: "SMS synced; network mode restored",
    temp4gStepSwitch: "Switching to 4G LTE…",
    temp4gStepPull: "On 4G LTE, pulling queued SMS…",
    temp4gStepSend: "On 4G LTE, sending SMS…",
    temp4gStepRestore: "Restoring 5G network…",
    temp4gStepDone: "Done, network restored",
    temp4gStepFailed: "4G sync failed",
  },
  toast: {
    syncStarted: "Syncing messages from the SIM card",
    synced: "SMS sync completed",
    syncFailed: "SMS sync failed: {reason}",
    syncUnavailable:
      "The device cannot report sync results. Update the device and try again.",
    deleted: "Deleted {count} messages",
    deleted_one: "Deleted {count} message",
    deletedSim: "Deleted {count} messages ({sim} on the SIM card)",
    deletedSim_one: "Deleted {count} message ({sim} on the SIM card)",
    sent: "Sent",
    sentParts: "Sent ({count} parts)",
    sendFailed: "Could not send",
    copyFailed: "Could not copy",
  },
  form: {
    numberInvalid: "Digits only, with an optional leading +, up to 20",
    textRequired: "Enter a message",
    textTooLong: "Too long: {chars}/{max} characters",
    tooManyParts: "Needs {parts} parts; at most {max}",
  },
  actions: {
    unread: "{unread} unread / {total} total",
    storageTitle: "{store} storage, read {time}",
    storage: "SIM {used}/{total}",
    sync: "Sync",
    pull4g: "Pull SMS via 4G (auto-restore)",
    deleteAll: "Delete all",
    deleteAllTitle: "Delete all messages",
    deleteAllDescription:
      "Every message in the device's message store will be deleted. This cannot be undone.",
    new: "New message",
    push: "Push",
  },
  list: {
    searchLabel: "Search conversations",
    searchPlaceholder: "Search numbers or text",
    clearSearch: "Clear search",
    all: "All",
    unread: "Unread",
    count: "{count} conversations",
    count_one: "{count} conversation",
    emptyTitle: "No messages",
    emptyDescription: "Messages you receive and send show up here.",
    noMatchTitle: "No matching conversations",
    noMatchDescription: "Try other words, or switch to “All”.",
    loadMore: "Load more conversations",
    me: "Me: ",
    blank: "(empty)",
  },
  thread: {
    back: "Back to conversations",
    loading: "Loading…",
    count: "{count} messages",
    count_one: "{count} message",
    deleteConversation: "Delete conversation",
    deleteConversationTitle: "Delete the whole conversation",
    deleteConversationDescription:
      "All {count} messages with {peer} will be deleted one by one.",
    deleteConversationDescription_one:
      "The {count} message with {peer} will be deleted.",
    emptyTitle: "No messages",
    emptyDescription: "This conversation has no messages yet.",
    older: "Older messages",
    deleteOneTitle: "Delete this message",
    quote: "“{text}”",
  },
  bubble: {
    coding8bit: "8-bit",
    parts: "{count} parts",
    incomplete: "Received {have}/{total} parts",
    incompleteTitle: "Missing SMS parts are shown as [...]",
    menu: "Message actions",
    copyText: "Copy text",
  },
  composer: {
    notNumber: "This sender is not a phone number; you cannot reply.",
    jobTitle: "Sending SMS",
    textLabel: "Message",
    placeholder: "Type a message…",
    send: "Send",
    sending: "Sending",
  },
  newMessage: {
    title: "New message",
    description:
      "Up to 10 parts: GSM-7 holds 160 characters per message (153 per part), text with Chinese or other characters 70 (67).",
    number: "Number",
    numberPlaceholder: "Enter number",
    callingCode: "Country or region calling code, {code}",
    callingCodeSearch: "Search countries or calling codes",
    callingCodeEmpty: "No matching countries or calling codes",
    localNumber: "Local number / short code",
    fullNumber: "Full number",
    recipientHistory: "Recent recipients",
    recipientHistorySearch: "Search previous recipients",
    recipientHistoryEmpty: "No previous recipients",
    recipientHistoryNoMatch: "No matching numbers",
    recipientHistoryFailed: "Could not load previous recipients",
    text: "Message",
  },
  remote: {
    title: "SMS remote control",
    description:
      "Text commands to the F50 from an allowed number; it answers by SMS.",
    loadFailed: "Could not read the remote control settings",
    enabled: "Turn on SMS remote control",
    enabledHint:
      "Only the numbers below are heard; commands older than 10 minutes are not run.",
    numbers: "Allowed numbers",
    numbersHint: "Separate numbers with commas; +86 may be left out.",
    secret: "Passphrase",
    secretKeep: "Set (leave empty to keep it)",
    secretNone: "Optional",
    secretHint:
      'With one set, a message must start with it ("word status"), and unknown commands get the help. Without one, only exact commands count, so ordinary messages are left alone.',
    commands: "Commands",
    commandList:
      "status, traffic, balance, proxy on, proxy off, node <name>, wifi on, wifi off, reboot, help (Chinese also works)",
    example:
      'E.g. send "status": the F50 replies with signal, IP, proxy, data used and balance.',
    exampleSecret:
      'E.g. send "<passphrase> status": the F50 replies with signal, IP, proxy, data used and balance.',
    history: "Recent commands",
    saved: "SMS remote control saved",
  },
  push: {
    loadFailed: "Could not read the push settings",
    title: "Telegram push",
    description:
      "Every received SMS is forwarded to a chat by your Telegram bot.",
    enabled: "Push received SMS",
    enabledDescription:
      "When off, nothing is pushed and anything still queued is dropped.",
    token: "Bot token",
    tokenHint:
      "Send /newbot to @BotFather in Telegram to get one. The device keeps it and never shows it again.",
    tokenKeep: "Set ({hint}); leave empty to keep it",
    tokenInvalid: "Expected digits:letters, e.g. 123456789:AAH…",
    tokenRequired: "Enter the bot token",
    chat: "Chat ID",
    chatHint:
      "A user's or group's numeric ID (groups start with -100), or a public channel's @username. Message the bot first (or add it to the group or channel), or it cannot write to you.",
    chatInvalid: "A numeric ID (may start with -) or an @channel",
    chatRequired: "Enter the chat ID",
    chatIsBot:
      "This is the bot's own ID (the digits before the token's colon). Enter your own or a group's chat ID: message the bot first, then read it from getUpdates or @userinfobot.",
    api: "API base",
    apiHint:
      "Leave empty for the official API. If Telegram cannot be reached directly, enter a self-hosted Bot API or a reverse proxy.",
    apiInvalid: "An http(s):// address without a query",
    proxy: "Send through the proxy",
    proxyDescription:
      "Reaches Telegram through the proxy while it runs; when off, always connects directly.",
    proxyIdle:
      "The proxy is not running, so this connects directly; once the proxy runs, pushes go through it.",
    test: "Send test",
    testSent: "Test message sent; check Telegram",
    saved: "Push settings saved",
    lastOk: "Last push succeeded · {ago}",
    lastFailed: "Last push failed · {ago}",
    queued: "{count} queued",
    queued_one: "{count} queued",
  },
  deleteDialog: {
    alsoSim: "Also delete the copies on the SIM card",
    alsoSimDescription:
      "Unchecked, messages are deleted only from the device's store; deleted messages are not synced back from the SIM card.",
  },
  counter: {
    titleGsm: "{chars} characters · {units} septets · {perPart} per part",
    titleUcs2: "{chars} characters · {units} UTF-16 units · {perPart} per part",
    text: "{coding} · {parts}/{max} parts · {remaining} left",
  },
};
export default m;
