import { type Key, t } from "@/i18n";
import {
  ActivityIcon,
  ArrowUpDownIcon,
  CardSimIcon,
  ChartNoAxesColumnIcon,
  CpuIcon,
  GaugeIcon,
  GlobeIcon,
  GlobeLockIcon,
  InfoIcon,
  LayoutDashboardIcon,
  LightbulbIcon,
  ListChecksIcon,
  LockIcon,
  type LucideIcon,
  MessageSquareIcon,
  NetworkIcon,
  PowerIcon,
  RadarIcon,
  ScrollTextIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  SplitIcon,
  SquareTerminalIcon,
  SignalIcon,
  TerminalIcon,
  UsbIcon,
  WifiIcon,
} from "lucide-react";

export interface NavItem {
  title: Key;
  path: string;
  icon: LucideIcon;
  /** The page fills the whole content area edge to edge (no padding, no width cap) and scrolls by itself. */
  fullBleed?: boolean;
}

export interface NavGroup {
  title: Key;
  items: NavItem[];
}

/**
 * Every page of the app, as the sidebar shows them (the routes in App.tsx match these paths). Grouped and ordered by
 * how often they are visited: the daily pages first (dashboard, messages, system), then the radio in the order it is
 * checked (signal, usage, then the set-once APN and SIM), the connections, the device, and last what needs care
 * (locks, AT commands) or is for diagnosis.
 */
export const NAV: NavGroup[] = [
  {
    title: "nav.group.overview",
    items: [
      { title: "nav.page.dashboard", path: "/", icon: LayoutDashboardIcon },
      {
        title: "nav.page.sms",
        path: "/sms",
        icon: MessageSquareIcon,
        fullBleed: true,
      },
      {
        title: "nav.page.systemInfo",
        path: "/system/overview",
        icon: InfoIcon,
      },
    ],
  },
  {
    title: "nav.group.mobile",
    items: [
      { title: "nav.page.signal", path: "/cellular/signal", icon: SignalIcon },
      { title: "nav.page.traffic", path: "/cellular/traffic", icon: GaugeIcon },
      { title: "nav.page.data", path: "/cellular/data", icon: ArrowUpDownIcon },
      { title: "nav.page.sim", path: "/cellular/sim", icon: CardSimIcon },
    ],
  },
  {
    title: "nav.group.connect",
    items: [
      { title: "nav.page.wifi", path: "/network/wifi", icon: WifiIcon },
      {
        title: "nav.page.wifiClient",
        path: "/network/wifi-client",
        icon: ActivityIcon,
      },
      { title: "nav.page.lan", path: "/network/lan", icon: NetworkIcon },
      { title: "nav.page.usb", path: "/network/usb", icon: UsbIcon },
      { title: "nav.page.ddns", path: "/network/ddns", icon: GlobeIcon },
    ],
  },
  {
    title: "nav.group.proxy",
    items: [
      { title: "nav.page.proxy", path: "/proxy", icon: GlobeLockIcon },
      {
        title: "nav.page.proxyRules",
        path: "/proxy/rules",
        icon: SplitIcon,
        fullBleed: true,
      },
      {
        title: "nav.page.proxyData",
        path: "/proxy/data",
        icon: ChartNoAxesColumnIcon,
        fullBleed: true,
      },
      {
        title: "nav.page.proxySettings",
        path: "/proxy/settings",
        icon: SlidersHorizontalIcon,
      },
    ],
  },
  {
    title: "nav.group.device",
    items: [
      {
        title: "nav.page.settings",
        path: "/system/settings",
        icon: SettingsIcon,
      },
      { title: "nav.page.cpu", path: "/system/cpu", icon: CpuIcon },
      { title: "nav.page.leds", path: "/system/leds", icon: LightbulbIcon },
    ],
  },
  {
    title: "nav.group.advanced",
    items: [
      { title: "nav.page.locks", path: "/cellular/locks", icon: LockIcon },
      {
        title: "nav.page.at",
        path: "/tools/at",
        icon: TerminalIcon,
        fullBleed: true,
      },
      {
        title: "nav.page.shell",
        path: "/tools/shell",
        icon: SquareTerminalIcon,
        fullBleed: true,
      },
      {
        title: "nav.page.capture",
        path: "/tools/capture",
        icon: RadarIcon,
        fullBleed: true,
      },
      { title: "nav.page.jobs", path: "/tools/jobs", icon: ListChecksIcon },
      {
        title: "nav.page.logs",
        path: "/system/logs",
        icon: ScrollTextIcon,
        fullBleed: true,
      },
      { title: "nav.page.boot", path: "/system/boot", icon: PowerIcon },
    ],
  },
];

/**
 * The group and the page a path belongs to: the page itself, or for a page the sidebar does not list (/proxy/node)
 * the listed page it sits under; null otherwise.
 */
export function locate(
  pathname: string,
): { group: NavGroup; item: NavItem } | null {
  for (const group of NAV)
    for (const item of group.items)
      if (item.path === pathname) return { group, item };
  for (const group of NAV)
    for (const item of group.items)
      if (item.path !== "/" && pathname.startsWith(`${item.path}/`))
        return { group, item };
  return null;
}

/** The page title for the header, in the current language. */
export function titleOf(pathname: string): string {
  for (const g of NAV)
    for (const i of g.items) if (i.path === pathname) return t(i.title);
  return "";
}
