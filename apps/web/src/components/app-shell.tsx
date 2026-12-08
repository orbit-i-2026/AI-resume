"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell, Briefcase, Building2, FileSearch, FileText, LayoutDashboard, ListChecks, LogOut, Search, Settings, Shield,
  Sparkles, User,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ComponentType, ReactNode } from "react";
import { api } from "@/lib/api";
import { useRequireRole } from "@/lib/hooks";
import type { Notification, Page } from "@/lib/types";
import { ThemeToggle } from "./theme-toggle";
import { Alert, cn, LoadingBlock } from "./ui";

type NavItem = { href: string; label: string; icon: ComponentType<{ className?: string }> };
type NavGroup = { heading: string; items: NavItem[] };

const PORTAL: Record<Role, string> = {
  candidate: "Job Seeker Portal",
  employer: "Employer Portal",
  admin: "Administration",
};

const NAV: Record<Role, NavGroup[]> = {
  candidate: [
    { heading: "Overview", items: [{ href: "/candidate", label: "Dashboard", icon: LayoutDashboard }] },
    {
      heading: "AI Career Agent",
      items: [
        { href: "/candidate/analysis", label: "Resume Analysis", icon: FileSearch },
        { href: "/candidate/recommendations", label: "Recommended Jobs", icon: Sparkles },
        { href: "/jobs", label: "Search Jobs", icon: Search },
      ],
    },
    {
      heading: "Applications",
      items: [{ href: "/candidate/applications", label: "Application Tracker", icon: ListChecks }],
    },
    {
      heading: "My Account",
      items: [
        { href: "/candidate/resumes", label: "My Resumes", icon: FileText },
        { href: "/candidate/profile", label: "My Profile", icon: User },
        { href: "/notifications", label: "Notifications", icon: Bell },
        { href: "/settings", label: "Settings", icon: Settings },
      ],
    },
  ],
  employer: [
    { heading: "Overview", items: [{ href: "/employer", label: "Dashboard", icon: LayoutDashboard }] },
    {
      heading: "Recruitment",
      items: [
        { href: "/employer/company", label: "Company", icon: Building2 },
        { href: "/employer/jobs/new", label: "Post a Job", icon: Briefcase },
      ],
    },
    {
      heading: "My Account",
      items: [
        { href: "/notifications", label: "Notifications", icon: Bell },
        { href: "/settings", label: "Settings", icon: Settings },
      ],
    },
  ],
  admin: [
    { heading: "Administration", items: [{ href: "/admin", label: "Admin Console", icon: Shield }] },
    { heading: "My Account", items: [{ href: "/settings", label: "Settings", icon: Settings }] },
  ],
};

type Role = "candidate" | "employer" | "admin";

function isActive(pathname: string, href: string, role: Role): boolean {
  if (href === `/${role}`) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function AppShell({ role, children }: { role: Role; children: ReactNode }) {
  const { me, allowed, forbidden } = useRequireRole(role);
  const pathname = usePathname();
  const router = useRouter();
  const qc = useQueryClient();
  const unread = useQuery({
    queryKey: ["notifications", "unread"],
    queryFn: () => api<Page<Notification>>("/notifications?unread_only=true&page_size=1"),
    enabled: allowed,
    refetchInterval: 30_000,
  });

  async function logout() {
    try {
      await api("/auth/logout", { method: "POST" });
    } finally {
      qc.clear();
      router.replace("/login");
    }
  }

  const items = NAV[role].flatMap((g) => g.items);
  const name = me.data?.full_name ?? "";
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?";
  const current = items.find((i) => isActive(pathname, i.href, role));
  return (
    <div className="min-h-screen bg-bg lg:flex">
      <a href="#main" className="sr-only-focusable fixed left-2 top-2 z-50 rounded-md bg-surface px-3 py-2">Skip to content</a>

      {/* ---------------------------------------------------------------- sidebar (desktop) */}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col bg-sidebar text-sidebar-text lg:flex">
        <Link href="/" className="flex h-16 items-center gap-2.5 px-5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-sm font-black text-[#042f2e]" aria-hidden>CP</span>
          <span className="leading-tight">
            <span className="block text-[15px] font-bold text-white">CareerPilot AI</span>
            <span className="block text-[11px] text-sidebar-muted">{PORTAL[role]}</span>
          </span>
        </Link>
        <nav aria-label="Primary" className="flex-1 overflow-y-auto px-3 py-2">
          {NAV[role].map((group) => (
            <div key={group.heading} className="mb-4">
              <p className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-sidebar-muted">{group.heading}</p>
              <ul className="space-y-0.5">
                {group.items.map((item) => {
                  const active = isActive(pathname, item.href, role);
                  return (
                    <li key={item.href}>
                      <Link href={item.href} aria-current={active ? "page" : undefined}
                        className={cn(
                          "relative flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors",
                          active ? "bg-sidebar-active font-semibold text-white" : "hover:bg-sidebar-hover hover:text-white",
                        )}>
                        {active && <span className="absolute inset-y-1.5 left-0 w-1 rounded-r bg-accent" aria-hidden />}
                        <item.icon className={cn("h-4 w-4", active && "text-accent")} aria-hidden />{item.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        {me.data && (
          <div className="flex items-center gap-3 border-t border-white/10 px-4 py-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sidebar-active text-sm font-bold text-white" aria-hidden>{initials}</span>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-sm font-semibold text-white">{name}</span>
              <span className="block truncate text-xs text-sidebar-muted">{me.data.email}</span>
            </span>
            <button onClick={logout} className="rounded-md p-2 hover:bg-sidebar-hover hover:text-white" aria-label="Sign out" title="Sign out">
              <LogOut className="h-4 w-4" aria-hidden />
            </button>
          </div>
        )}
      </aside>

      <div className="min-w-0 flex-1">
        {/* -------------------------------------------------------------- top bar */}
        <header className="sticky top-0 z-40 border-b border-border bg-header/95 text-header-text backdrop-blur">
          <div className="flex h-16 items-center gap-3 px-4 lg:px-8">
            <Link href="/" className="font-bold lg:hidden">CareerPilot AI</Link>
            <div className="hidden min-w-0 lg:block">
              <p className="text-xs text-text-muted">{PORTAL[role]}</p>
              <p className="truncate text-sm font-semibold">{current?.label ?? ""}</p>
            </div>
            <div className="ml-auto flex items-center gap-1 text-sm">
              <ThemeToggle />
              <Link href="/notifications" className="relative flex h-9 w-9 items-center justify-center rounded-md text-text-muted hover:bg-surface-muted hover:text-text"
                aria-label={`Notifications${unread.data?.total ? `, ${unread.data.total} unread` : ""}`}>
                <Bell className="h-4 w-4" aria-hidden />
                {!!unread.data?.total && <span className="absolute right-0.5 top-0.5 min-w-4 rounded-full bg-danger px-1 text-center text-[10px] font-bold leading-4 text-on-danger">{unread.data.total}</span>}
              </Link>
              {me.data && <span className="ml-1 hidden h-9 w-9 items-center justify-center rounded-full bg-primary-soft text-sm font-bold text-primary sm:flex lg:hidden" aria-hidden>{initials}</span>}
              <button onClick={logout} className="flex h-9 items-center gap-1.5 rounded-md px-2 text-text-muted hover:bg-surface-muted hover:text-text lg:hidden" aria-label="Sign out">
                <LogOut className="h-4 w-4" aria-hidden />
              </button>
            </div>
          </div>
          <nav aria-label="Primary mobile" className="flex gap-1 overflow-x-auto border-t border-border px-2 py-1.5 lg:hidden">
            {items.map((item) => (
              <Link key={item.href} href={item.href}
                className={cn("whitespace-nowrap rounded-md px-2.5 py-1 text-xs", isActive(pathname, item.href, role) ? "bg-primary text-on-primary" : "text-text-muted hover:bg-surface-muted")}>
                {item.label}
              </Link>
            ))}
          </nav>
        </header>
        <main id="main" className="min-w-0 px-4 py-6 lg:px-8">
          <div className="mx-auto max-w-7xl">
            {me.isLoading || (!me.data && !me.isError) ? <LoadingBlock /> : null}
            {me.isError && <Alert tone="danger" title="We couldn't verify your session">Please refresh the page.</Alert>}
            {forbidden && <Alert tone="warning" title="You don't have access to this area">This section is for {role} accounts.</Alert>}
            {allowed && children}
          </div>
        </main>
      </div>
    </div>
  );
}

/** Shell for pages any signed-in role can use (settings, notifications). */
export function AnyRoleShell({ children }: { children: ReactNode }) {
  const { me } = useRequireRole("candidate");
  const roles = me.data?.roles ?? [];
  const role = roles.includes("admin") ? "admin" : roles.includes("employer") ? "employer" : "candidate";
  if (!me.data) return <main className="mx-auto max-w-3xl px-4 py-8"><LoadingBlock /></main>;
  return <AppShell role={role}>{children}</AppShell>;
}
