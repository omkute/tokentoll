"use client";

import * as Dialog from "@radix-ui/react-dialog";
import {
  Activity,
  BarChart3,
  Coins,
  Command,
  Cpu,
  KeyRound,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Settings,
  Sun,
  Users,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useAuth } from "@/components/auth-provider";
import { formatTokens } from "@/lib/api";

interface NavItem {
  label: string;
  href: string;
  icon: typeof Activity;
  adminOnly?: boolean;
  liveDot?: boolean;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: "Observability",
    items: [
      { label: "Logs", href: "/logs", icon: Activity, liveDot: true },
      { label: "Dashboard", href: "/", icon: BarChart3 },
    ],
  },
  {
    title: "Models",
    items: [
      { label: "Providers", href: "/providers", icon: Cpu, adminOnly: true },
      { label: "Playground & Bench", href: "/playground", icon: Play },
    ],
  },
  {
    title: "Governance",
    items: [
      { label: "Virtual Keys", href: "/virtual-keys", icon: KeyRound },
      { label: "Budgets & Roles", href: "/budgets", icon: Coins },
      { label: "Team & Invites", href: "/team", icon: Users, adminOnly: true },
    ],
  },
  {
    title: "Configuration",
    items: [
      { label: "Settings", href: "/settings", icon: Settings, adminOnly: true },
    ],
  },
];

const PUBLIC_ROUTES = ["/login", "/setup"];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, loading, theme, toggleTheme, logout } = useAuth();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");

  const isPublic =
    PUBLIC_ROUTES.includes(pathname) || pathname.startsWith("/invite/");

  const visibleGroups = useMemo(() => {
    if (!user) return [];
    return NAV_GROUPS.map((group) => ({
      ...group,
      items: group.items.filter((item) => !item.adminOnly || user.isAdmin),
    })).filter((g) => g.items.length > 0);
  }, [user]);

  const flatItems = useMemo(
    () => visibleGroups.flatMap((g) => g.items),
    [visibleGroups],
  );

  const filteredCmdItems = useMemo(() => {
    const q = cmdQuery.trim().toLowerCase();
    if (!q) return flatItems;
    return flatItems.filter((item) => item.label.toLowerCase().includes(q));
  }, [cmdQuery, flatItems]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  if (isPublic) {
    return <>{children}</>;
  }

  if (loading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] text-sm text-[var(--fg-muted)]">
        Loading TokenToll Gateway...
      </div>
    );
  }

  const remainingTokens =
    user.effectiveTokenLimit !== null
      ? Math.max(0, user.effectiveTokenLimit - user.tokensUsed)
      : null;

  const activeNav = flatItems.find((i) => i.href === pathname);

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between">
      <div>
        <div className="flex h-14 items-center justify-between border-b px-3">
          <Link href="/" className="flex items-center gap-2.5 overflow-hidden">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#33C09E] font-mono text-sm font-bold text-black">
              B
            </div>
            {!collapsed && (
              <div className="flex flex-col leading-tight">
                <span className="text-sm font-semibold tracking-tight">
                  TokenToll
                </span>
                <span className="text-[11px] text-[var(--fg-muted)]">
                  Bifrost AI Gateway
                </span>
              </div>
            )}
          </Link>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="hidden rounded-md p-1 text-[var(--fg-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--fg)] lg:block"
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        </div>

        <nav className="space-y-5 p-3">
          {visibleGroups.map((group) => (
            <div key={group.title}>
              {!collapsed && (
                <div className="mb-1.5 px-2 text-[11px] font-medium tracking-wider text-[var(--fg-muted)] uppercase">
                  {group.title}
                </div>
              )}
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const active = pathname === item.href;
                  const Icon = item.icon;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setMobileOpen(false)}
                      className={`flex items-center justify-between rounded-md px-2.5 py-2 text-sm transition-colors ${
                        active
                          ? "bg-[var(--accent-soft)] font-medium text-[#33C09E]"
                          : "text-[var(--fg-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--fg)]"
                      }`}
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <Icon className="h-4 w-4 shrink-0" />
                        {!collapsed && <span>{item.label}</span>}
                      </span>
                      {!collapsed && item.liveDot && (
                        <span className="h-2 w-2 rounded-full bg-[#33C09E]" />
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </div>

      <div className="border-t p-3">
        {!collapsed ? (
          <div className="rounded-lg border bg-[var(--bg-subtle)] p-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium truncate">{user.name}</span>
              <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[#33C09E]">
                {user.isAdmin ? "Admin" : user.roleName}
              </span>
            </div>
            <div className="mt-1 truncate text-[11px] text-[var(--fg-muted)]">
              {user.email}
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px]">
              <span className="text-[var(--fg-muted)]">Quota left</span>
              <span className="font-mono font-medium">
                {formatTokens(remainingTokens)}
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[var(--bg)] text-[var(--fg)]">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden shrink-0 border-r bg-[var(--surface)] transition-all duration-150 lg:block ${
          collapsed ? "w-16" : "w-60"
        }`}
      >
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 w-64 border-r bg-[var(--surface)]">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between border-b bg-[var(--surface)] px-4 lg:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="rounded-md p-1.5 text-[var(--fg-muted)] hover:bg-[var(--surface-muted)] lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm">
              <span className="text-[var(--fg-muted)]">Gateway</span>
              <span className="text-[var(--fg-muted)]">/</span>
              <span className="font-medium">
                {activeNav?.label ?? "Console"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              className="hidden items-center gap-2 rounded-md border bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--fg-muted)] hover:text-[var(--fg)] sm:flex"
            >
              <Command className="h-3.5 w-3.5" />
              <span>Quick Jump</span>
              <kbd className="rounded border px-1 font-mono text-[10px]">
                ⌘K
              </kbd>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className="rounded-md border p-1.5 text-[var(--fg-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--fg)]"
              title="Toggle theme"
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void logout()}
              className="flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs text-[var(--fg-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--fg)]"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>

        <main className="flex-1 bg-[var(--bg-subtle)] p-4 lg:p-6">
          <div className="mx-auto max-w-7xl">{children}</div>
        </main>
      </div>

      {/* ⌘K Command Palette */}
      <Dialog.Root open={cmdOpen} onOpenChange={setCmdOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs" />
          <Dialog.Content className="fixed top-[20%] left-1/2 z-50 w-full max-w-md -translate-x-1/2 rounded-xl border bg-[var(--surface)] p-3 shadow-2xl">
            <Dialog.Title className="sr-only">Command Palette</Dialog.Title>
            <input
              autoFocus
              value={cmdQuery}
              onChange={(e) => setCmdQuery(e.target.value)}
              placeholder="Jump to page..."
              className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 text-sm outline-none focus:border-[#33C09E]"
            />
            <div className="mt-2 max-h-64 space-y-1 overflow-y-auto">
              {filteredCmdItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.href}
                    type="button"
                    onClick={() => {
                      setCmdOpen(false);
                      setCmdQuery("");
                      router.push(item.href);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm hover:bg-[var(--accent-soft)] hover:text-[#33C09E]"
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
