"use client";

import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge, Button, cn, EmptyState, ErrorState, Field, LinkButton, LoadingBlock, Panel, Select, StageTracker, table } from "@/components/ui";
import { api } from "@/lib/api";
import { clock, date, dateTime, label, STATUS_TEXT, STATUS_TONE, timeAgo } from "@/lib/format";
import type { Dashboard } from "@/lib/types";

const STATUSES = ["submitted", "shortlisted", "interview", "offer", "hired", "rejected", "withdrawn"];

export default function ApplicationTrackerPage() {
  const [status, setStatus] = useState("");
  // Shares the live dashboard snapshot, so the tracker and dashboard always agree.
  const dash = useQuery({ queryKey: ["dashboard"], queryFn: () => api<Dashboard>("/candidate/dashboard"), refetchInterval: 10_000 });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  if (dash.isLoading) return <LoadingBlock />;
  if (dash.isError && !dash.data) return <ErrorState error={dash.error} onRetry={() => dash.refetch()} />;
  const d = dash.data!;
  const rows = d.applications.filter((a) => !status || a.status === status);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3 border-b-2 border-primary pb-3">
        <div>
          <h1 className="text-xl font-bold">Application Tracker</h1>
          <p className="text-sm text-text-muted">Live status of your applications. Statuses change only when an employer updates them or you withdraw.</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="border border-success px-2 py-1 text-xs text-success" role="status">Live · updated {clock(d.generated_at)}</span>
          <Button variant="secondary" size="sm" loading={dash.isFetching} onClick={() => dash.refetch()}><RefreshCw className="h-3.5 w-3.5" aria-hidden />Refresh</Button>
        </div>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-px border border-border bg-border text-sm sm:grid-cols-4 lg:grid-cols-7">
        {d.pipeline.map((p) => (
          <button key={p.status} onClick={() => setStatus(status === p.status ? "" : p.status)} aria-pressed={status === p.status}
            className={cn("bg-surface px-3 py-2 text-left hover:bg-surface-muted", status === p.status && "bg-primary-soft")}>
            <span className="block text-[11px] font-bold uppercase tracking-wide text-text-muted">{STATUS_TEXT[p.status] ?? label(p.status)}</span>
            <span className="text-xl font-bold tabular-nums">{p.count}</span>
          </button>
        ))}
      </div>

      {d.applications.length === 0 ? (
        <EmptyState title="No applications yet" description="When you apply to jobs, you can track every stage here in real time."
          action={<LinkButton href="/candidate/analysis" variant="secondary">Find matching jobs</LinkButton>} />
      ) : (
        <Panel title="All Applications" subtitle={`${rows.length} of ${d.applications.length} shown`}
          actions={<div className="w-44"><Field label="Filter by status">{(a) => (
            <Select {...a} className="h-8" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>{STATUSES.map((s) => <option key={s} value={s}>{STATUS_TEXT[s] ?? label(s)}</option>)}
            </Select>
          )}</Field></div>}>
          <div className={table.wrap}>
            <table className={table.table}>
              <caption className="sr-only">Your applications</caption>
              <thead><tr>
                <th className={table.th}>Job title</th><th className={table.th}>Company</th><th className={table.th}>Applied on</th>
                <th className={table.th}>Status</th><th className={table.th}>Stage progress</th><th className={table.th}>Viewed by employer</th>
                <th className={table.th}>Last update</th><th className={table.th}>Next interview</th><th className={table.th}><span className="sr-only">Open</span></th>
              </tr></thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id}>
                    <td className={cn(table.td, "font-semibold")}><Link href={`/candidate/applications/${a.id}`} className="text-primary hover:underline">{a.job?.title ?? "—"}</Link></td>
                    <td className={table.td}>{a.job?.company ?? "—"}</td>
                    <td className={table.td}>{date(a.submitted_at)}</td>
                    <td className={table.td}><Badge tone={STATUS_TONE[a.status]}>{STATUS_TEXT[a.status] ?? label(a.status)}</Badge></td>
                    <td className={table.td}><StageTracker stages={a.stages} compact /><span className="text-xs text-text-muted">{a.current_stage}</span></td>
                    <td className={table.td}>{a.first_viewed_at ? dateTime(a.first_viewed_at) : "Not yet"}</td>
                    <td className={table.td} title={dateTime(a.last_update_at)}>{timeAgo(a.last_update_at, now)}</td>
                    <td className={table.td}>{a.next_interview ? dateTime(a.next_interview.starts_at) : "—"}</td>
                    <td className={cn(table.td, "text-right")}><Link href={`/candidate/applications/${a.id}`} className="text-primary underline">Details</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </>
  );
}
