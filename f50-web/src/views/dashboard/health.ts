import { t } from "@/i18n";
import type { ProxyStatus } from "@/views/proxy/types";
import type { DashboardStatus } from "./types";

export interface Issue {
  text: string;
  bad: boolean;
  to: string;
}

/** Use the same conditions on the proxy card and in the overview. */
export function proxyIssue(proxy?: ProxyStatus): Issue | null {
  if (!proxy?.enabled) return null;
  const issue = (text: string, bad = true) => ({ text, bad, to: "/proxy" });
  if (proxy.blocked) return issue(t("proxy.page.blockedTitle"));
  if (proxy.state === "error" || (proxy.state === "starting" && proxy.error))
    return issue(t("dashboard.network.proxyError"));
  if (proxy.state !== "running") return issue(t("dashboard.network.proxyStarting"), false);
  const health = proxy.health;
  if (health?.online === false) return issue(t("proxy.hero.offline"));
  if (proxy.routing === "direct") return null;
  if (health?.recovering) return issue(t("dashboard.network.recovering"), false);
  if (health?.node_ok === false) return issue(t("proxy.hero.nodeDown"));
  if (health?.node_ok == null) return issue(t("dashboard.network.proxyWaiting"), false);
  if (health.pool_saturated) return issue(t("proxy.hero.nodeBusy"), false);
  return null;
}

export function issuesOf(s: DashboardStatus, proxy?: ProxyStatus): Issue[] {
  const out: Issue[] = [];
  const add = (text: string, to: string, bad = false) => out.push({ text, to, bad });
  const modem = s.modem?.ok ? s.modem.data : null;
  const data = s.data?.ok ? s.data.data : null;
  const traffic = s.traffic?.ok ? s.traffic.data : null;
  const system = s.system?.ok ? s.system.data : null;
  const uplink = s.wificlient?.ok ? s.wificlient.data : null;

  if (modem) {
    if (!modem.radio_allowed) add(t("dashboard.hero.radioOff"), "/cellular/signal", true);
    else if (!modem.registered) add(t("dashboard.hero.unregistered"), "/cellular/signal", true);
    else if (modem.signal) {
      // Match the orange/red ranges in the signal meters.
      if (modem.signal.rsrp != null && modem.signal.rsrp < -105)
        add(t("dashboard.network.weak"), "/cellular/signal");
      if (modem.signal.sinr != null && modem.signal.sinr < 5)
        add(t("dashboard.network.interference"), "/cellular/signal");
    }
    if (modem.roaming) add(t("dashboard.hero.roaming"), "/cellular/data");
  } else add(t("dashboard.health.modem"), "/cellular/signal", true);
  if (!data || !system || !traffic)
    add(t("dashboard.network.sampleMissing"), "/system/overview");
  if (data?.state === "failed") add(t("dashboard.health.dataFailed"), "/cellular/data", true);
  else if (data?.state === "down" && !uplink?.active)
    add(t("dashboard.health.dataOff"), "/cellular/data");
  else if (data?.state === "held" || data?.state === "connecting")
    add(t(`dashboard.dataPhase.${data.state}`), "/cellular/data");
  if (uplink?.active && !uplink.firewall_ok)
    add(t("dashboard.uplink.firewall"), "/network/wifi-client", true);
  if (traffic?.cap.cut_active)
    add(t("dashboard.hero.cutActive"), "/cellular/traffic", true);
  else if (traffic?.cap.level === "over")
    add(t("dashboard.hero.level.over"), "/cellular/traffic", true);
  else if (traffic?.cap.level === "warn")
    add(t("dashboard.hero.level.warn"), "/cellular/traffic");
  if (system?.heat_alarm) add(t("dashboard.hero.hot"), "/system/cpu", true);
  else {
    const temp = system?.temperatures.hottest ?? system?.temperatures.cpu;
    if (temp != null && temp >= 70) add(t("dashboard.health.warm"), "/system/cpu");
  }
  if (system?.cpu_throttling) add(t("dashboard.hero.cpuThrottling"), "/system/cpu");
  const issue = proxyIssue(proxy);
  if (issue) out.push(issue);
  return out.sort((a, b) => Number(b.bad) - Number(a.bad));
}
