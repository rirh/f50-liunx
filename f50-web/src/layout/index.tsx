import {
  type CSSProperties,
  Fragment,
  Suspense,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  Link,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { LanguageSwitcher } from "@/components/f50/language-switcher";
import { LiveProvider } from "@/components/providers/live-provider";
import { ThemeToggleButton } from "@/components/theme/theme-toggle-button";
import { AppInfo, formatBuildTime } from "@/components/ui/app-info";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import {
  CommandSearchDialog,
  type CommandSearchGroup,
} from "@/components/ui/command-search";
import { NotificationBell } from "@/components/ui/notification-bell";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { SweepShine } from "@/components/ui/sweep-shine";
import { Toaster } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { UpdateNotice } from "@/components/ui/update-notice";
import { useSession } from "@/hooks/use-session";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { AppSidebar } from "@/layout/app-sidebar";
import { NAV, type NavItem, locate } from "@/layout/nav";
import { PageTransition } from "@/layout/page-transition";
import { RouteTags } from "@/layout/route-tags";
import { useUnread } from "@/views/sms/queries";
import { name as appName, version as appVersion } from "../../package.json";

const PUBLIC_ENV = Object.fromEntries(
  Object.entries(import.meta.env)
    .filter(([key]) => key !== "VITE_BUILD_TIME")
    .sort(([a], [b]) => a.localeCompare(b)),
);

const APP_INFO: Record<string, unknown> = {
  [appName]: `v${appVersion}`,
  "build time": formatBuildTime(import.meta.env.VITE_BUILD_TIME, "Asia/Shanghai"),
  env: PUBLIC_ENV,
};

export function PageFallback() {
  return (
    <div className="py-16 text-center text-muted-foreground">
      <SweepShine>{t("app.loading")}</SweepShine>
    </div>
  );
}

/** Notices and toasts, shared by the login page and the app shell. */
export function GlobalChrome() {
  return (
    <>
      <AppInfo info={APP_INFO} />
      <UpdateNotice
        labels={{
          title: t("app.pageUpdate.title"),
          description: t("app.pageUpdate.description"),
          action: t("app.pageUpdate.action"),
          updating: t("app.pageUpdate.running"),
          later: t("app.pageUpdate.later"),
        }}
      />
      <Toaster
        position="top-right"
        ripple={false}
        labels={{ dismiss: t("common.action.close") }}
      />
    </>
  );
}

/** Header unread SMS indicator rendered inside LiveProvider so live topic updates drive the badge. */
function SmsBell() {
  const navigate = useNavigate();
  const unread = useUnread();
  const count = unread.data?.unread ?? 0;
  const label =
    count > 0
      ? t("app.shell.notificationsUnread", { count })
      : t("app.shell.notificationsEmpty");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <NotificationBell
          count={count}
          size={32}
          color="red"
          onClick={() => navigate("/sms")}
          labels={{
            empty: t("app.shell.notificationsEmpty"),
            unread: (n) => t("app.shell.notificationsUnread", { count: n }),
          }}
          className="bg-transparent text-foreground/80 hover:bg-accent hover:text-foreground dark:bg-transparent dark:hover:bg-accent"
        />
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

const TABS_KEY = "f50-tabs";
const ALL = NAV.flatMap((g) => g.items);

function readTabs(): string[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(TABS_KEY) ?? "[]");
    if (Array.isArray(v)) {
      const known = v.filter(
        (p): p is string =>
          typeof p === "string" && ALL.some((i) => i.path === p),
      );
      if (known.length) return known;
    }
  } catch {
    // unreadable: start again from the dashboard
  }
  return ["/"];
}

/** Home › group › page; the dashboard is the home itself. */
function Crumbs({ pathname }: { pathname: string }) {
  const at = locate(pathname);
  const home = ALL[0];
  const trail: { label: string; to?: string }[] =
    !at || at.item.path === home.path
      ? [{ label: t(home.title) }]
      : [
          { label: t("app.shell.home"), to: home.path },
          { label: t(at.group.title) },
          { label: t(at.item.title) },
        ];
  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap">
        {trail.map((c, i) => (
          <Fragment key={i}>
            {i > 0 && <BreadcrumbSeparator className="max-sm:hidden" />}
            <BreadcrumbItem
              className={i < trail.length - 1 ? "hidden sm:inline-flex" : ""}
            >
              {i === trail.length - 1 ? (
                <BreadcrumbPage className="truncate font-medium">
                  {c.label}
                </BreadcrumbPage>
              ) : c.to ? (
                <BreadcrumbLink asChild>
                  <Link to={c.to}>{c.label}</Link>
                </BreadcrumbLink>
              ) : (
                <span>{c.label}</span>
              )}
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

/**
 * The signed-in shell, as one-template lays it out: an inset sidebar (groups, the user at the foot), and beside it a
 * header (sidebar toggle, a full-height divider, the breadcrumb, live state, language, theme), the tabs of the pages
 * opened in this visit, and the page in its own scroll area.
 */
export function AppLayout() {
  const session = useSession();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const active = locate(pathname)?.item ?? null;
  const [tabs, setTabs] = useState<string[]>(readTabs);

  // a page reached by link or address gets its tab during render (React's "adjust state on a prop change")
  if (active && !tabs.includes(active.path)) setTabs([...tabs, active.path]);
  useEffect(() => {
    try {
      sessionStorage.setItem(TABS_KEY, JSON.stringify(tabs));
    } catch {
      // storage unavailable: the tabs last for this page load
    }
  }, [tabs]);

  const searchGroups = useMemo<CommandSearchGroup[]>(
    () =>
      NAV.map((group) => ({
        id: group.title,
        label: t(group.title),
        items: group.items.map((item) => {
          const Icon = item.icon;
          return {
            id: item.path,
            label: t(item.title),
            description: item.path,
            icon: <Icon className="size-4" />,
            keywords:
              item.path === "/cellular/sim"
                ? ["sim", "iccid", "冲浪卡", "续费", "套餐", "充值", "激活"]
                : item.path === "/proxy"
                  ? [
                      "proxy",
                      "vless",
                      "vmess",
                      "trojan",
                      "ss",
                      "hysteria2",
                      "代理",
                    ]
                  : [item.path],
          };
        }),
      })),
    [],
  );

  if (!session)
    return <Navigate to="/login" replace state={{ from: pathname }} />;

  const items = tabs
    .map((p) => ALL.find((i) => i.path === p))
    .filter((i): i is NavItem => !!i);
  const close = (item: NavItem) => {
    if (items.length <= 1) return;
    const next = items.filter((i) => i.path !== item.path);
    setTabs(next.map((i) => i.path));
    if (active?.path === item.path) navigate(next.at(-1)!.path);
  };

  return (
    <LiveProvider>
      <SidebarProvider
        className="h-svh overflow-hidden"
        style={
          {
            "--sidebar-width": "calc(var(--spacing) * 60)",
            "--header-height": "3rem",
          } as CSSProperties
        }
      >
        <AppSidebar active={active} username={session.username} />
        <SidebarInset className="h-svh min-h-0 overflow-hidden md:h-[calc(100svh-1rem)]">
          <header className="flex h-(--header-height) shrink-0 items-center bg-background">
            <div className="flex h-full w-full min-w-0 items-center gap-3 px-3 lg:px-4">
              <SidebarTrigger className="-ml-1 size-8" />
              <Crumbs pathname={pathname} />
              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                <CommandSearchDialog
                  label={t("app.shell.searchLabel")}
                  placeholder={t("app.shell.searchPlaceholder")}
                  groups={searchGroups}
                  onSelect={(item) => navigate(item.id)}
                  labels={{
                    trigger: t("app.shell.searchTrigger"),
                    empty: t("app.shell.searchEmpty"),
                    navigate: t("app.shell.searchNavigate"),
                    open: t("app.shell.searchOpen"),
                    close: t("app.shell.searchClose"),
                    clear: t("app.shell.searchClear"),
                  }}
                />
                <SmsBell />
                <LanguageSwitcher />
                <ThemeToggleButton variant="ghost" />
              </div>
            </div>
          </header>
          <RouteTags
            active={active}
            items={items}
            onClose={close}
            onSelect={(i) => navigate(i.path)}
          />
          <main className="@container/main flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
            <PageTransition routeKey={pathname}>
              {active?.fullBleed ? (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <Suspense fallback={<PageFallback />}>
                    <Outlet />
                  </Suspense>
                </div>
              ) : (
                <div
                  className={cn(
                    "mx-auto flex w-full flex-col gap-6",
                    pathname === "/"
                      ? "max-w-[1480px] p-3 sm:p-4 xl:p-6"
                      : "max-w-6xl p-4 sm:p-6",
                  )}
                >
                  <Suspense fallback={<PageFallback />}>
                    <Outlet />
                  </Suspense>
                </div>
              )}
            </PageTransition>
          </main>
        </SidebarInset>
        <GlobalChrome />
      </SidebarProvider>
    </LiveProvider>
  );
}
