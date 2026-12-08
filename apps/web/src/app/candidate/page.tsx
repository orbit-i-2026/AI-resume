"use client";

import { useQuery } from "@tanstack/react-query";
import {
  Activity, Award, Bell, Briefcase, CalendarCheck, CheckCircle2, Circle, Download, Eye, MapPin, Percent, RefreshCw, Send, Sparkles,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { KeywordJobsTable, KeywordList, MissingKeywordsTable, ResumeUploader } from "@/components/career-agent";
import { Alert, Badge, Button, cn, ErrorState, LinkButton, LoadingBlock, Meter, Panel, StageTracker, table } from "@/components/ui";
import { api } from "@/lib/api";
import { clock, date, dateTime, label, location, STATUS_TEXT, STATUS_TONE, timeAgo } from "@/lib/format";
import type { Dashboard } from "@/lib/types";

const LIVE_INTERVAL_MS = 10_000;

const CHECK_LABELS: Record<string, { text: string; href: string }> = {
  headline: { text: "Professional headline", href: "/candidate/profile" },
  skills: { text: "At least 3 confirmed skills", href: "/candidate/analysis" },
  experience: { text: "Work experience confirmed", href: "/candidate/analysis" },
  preferences: { text: "Job preferences set", href: "/candidate/profile#preferences" },
  location: { text: "Location added", href: "/candidate/profile" },
};

const ACTIVITY_LABEL: Record<string, string> = { application: "Application", resume: "Resume", cover_letter: "Cover letter" };

type KpiTone = "primary" | "info" | "success" | "warning";
const KPI_TONE: Record<KpiTone, string> = {
  primary: "bg-primary-soft text-primary",
  info: "bg-info-soft text-info",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
};

function Kpi({ title, value, note, href, icon: Icon, tone = "primary" }: {
  title: string; value: string | number; note?: string; href?: string; icon: LucideIcon; tone?: KpiTone;
}) {
  const body = (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-xs font-medium text-text-muted">{title}</p>
        <p className="mt-1.5 text-2xl font-bold tabular-nums tracking-tight text-text">{value}</p>
        {note && <p className="mt-0.5 truncate text-xs text-text-muted">{note}</p>}
      </div>
      <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg", KPI_TONE[tone])} aria-hidden><Icon className="h-5 w-5" /></span>
    </div>
  );
  const box = "shadow-card block rounded-[var(--radius-card)] border border-border bg-surface p-4";
  return href ? <Link href={href} className={cn(box, "transition-colors hover:border-primary")}>{body}</Link> : <div className={box}>{body}</div>;
}

/** Circular completeness gauge; the percentage is printed in the middle, so it never relies on color. */
function Ring({ value }: { value: number }) {
  const r = 30, c = 2 * Math.PI * r, v = Math.max(0, Math.min(100, value));
  return (
    <div className="relative h-20 w-20 shrink-0">
      <svg viewBox="0 0 72 72" className="h-20 w-20 -rotate-90" aria-hidden>
        <circle cx="36" cy="36" r={r} fill="none" strokeWidth="7" className="stroke-surface-muted" />
        <circle cx="36" cy="36" r={r} fill="none" strokeWidth="7" strokeLinecap="round" className="stroke-primary"
          strokeDasharray={c} strokeDashoffset={c - (c * v) / 100} />
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        <span className="text-lg font-bold tabular-nums">{v}%</span>
      </span>
    </div>
  );
}

function greeting(now: number): string {
  const h = new Date(now).getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export default function JobSeekerDashboard() {
  const dash = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => api<Dashboard>("/candidate/dashboard"),
    // Live tracking: poll while the tab is visible; poll faster while the resume is still being analysed.
    refetchInterval: (q) => (q.state.data?.resume && ["queued", "processing"].includes(q.state.data.resume.status) ? 3000 : LIVE_INTERVAL_MS),
    refetchOnWindowFocus: true,
  });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  if (dash.isLoading) return <LoadingBlock label="Loading dashboard" />;
  if (dash.isError && !dash.data) return <ErrorState error={dash.error} onRetry={() => dash.refetch()} />;
  const d = dash.data!;
  const k = d.kpis;
  const c = d.candidate;
  const resume = d.resume;
  const processing = resume && ["queued", "processing"].includes(resume.status);

  return (
    <>
      {/* ------------------------------------------------------------------ welcome header */}
      <section aria-labelledby="dash-title" className="shadow-card mb-6 overflow-hidden rounded-[var(--radius-card)] border border-border bg-surface">
        <div className="h-1.5 bg-gradient-to-r from-primary via-accent to-info" aria-hidden />
        <div className="flex flex-wrap items-center gap-5 p-5 lg:p-6">
          <div className="min-w-0 flex-1 basis-80">
            <p className="text-sm font-medium text-primary">Job Seeker Dashboard</p>
            <h1 id="dash-title" className="mt-0.5 text-2xl font-bold tracking-tight">{greeting(now)}, {c.name.split(" ")[0]}</h1>
            <p className="mt-1 text-sm text-text-muted">Resume analysis, job recommendations, cover letters and live application tracking in one place.</p>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-text-muted">
              <span className="flex items-center gap-1.5"><Briefcase className="h-4 w-4" aria-hidden />{c.headline ?? "Headline not set"}</span>
              <span className="flex items-center gap-1.5"><MapPin className="h-4 w-4" aria-hidden />{c.location ?? "Location not set"}</span>
              <span className="flex items-center gap-1.5"><CalendarCheck className="h-4 w-4" aria-hidden />{c.years_experience != null ? `${c.years_experience} years experience` : "Experience not determined"}</span>
            </div>
          </div>
          <div className="flex items-center gap-3 rounded-lg border border-border bg-surface-muted px-4 py-3">
            <Ring value={c.completeness.percent} />
            <div className="text-sm">
              <p className="font-semibold">Profile completeness</p>
              <Link href="/candidate/profile" className="text-xs font-medium text-primary hover:underline">Improve profile</Link>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-border bg-surface-muted/60 px-5 py-3 lg:px-6">
          <span className={cn("flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-medium", dash.isError ? "border-danger/40 bg-danger-soft text-danger" : "border-success/30 bg-success-soft text-success")} role="status">
            <span className="relative flex h-2 w-2" aria-hidden>
              {!dash.isError && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-60" />}
              <span className={cn("relative inline-flex h-2 w-2 rounded-full", dash.isError ? "bg-danger" : "bg-success")} />
            </span>
            {dash.isError ? "Connection lost — retrying" : `Live · updated ${clock(d.generated_at)}`}
          </span>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" loading={dash.isFetching} onClick={() => dash.refetch()}><RefreshCw className="h-3.5 w-3.5" aria-hidden />Refresh</Button>
            <LinkButton href="/candidate/analysis" className="h-8 px-3"><Sparkles className="h-3.5 w-3.5" aria-hidden />Open Resume Analysis</LinkButton>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------------------------ KPIs */}
      <section aria-label="Summary" className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi title="Total applications" value={k.applications_total} note={`${k.applications_active} in progress`} href="/candidate/applications" icon={Send} />
        <Kpi title="Viewed by employers" value={k.viewed_by_employer} note="Applications opened" icon={Eye} tone="info" />
        <Kpi title="Response rate" value={`${k.response_rate}%`} note="Employer decisions" icon={Percent} tone="info" />
        <Kpi title="Active applications" value={k.applications_active} note="Awaiting a decision" icon={Activity} tone="warning" />
        <Kpi title="Interviews" value={k.interviews} note={`${k.upcoming_interviews} upcoming`} icon={CalendarCheck} tone="success" />
        <Kpi title="Offers" value={k.offers} note="Job offers received" icon={Award} tone="success" />
        <Kpi title="Recommended jobs" value={k.recommended_jobs} note="Matched to your resume" href="/candidate/analysis" icon={Sparkles} />
        <Kpi title="Unread notifications" value={k.unread_notifications} note="Open inbox" href="/notifications" icon={Bell} tone="warning" />
      </section>

      <div className="space-y-6">
        {/* 1. Resume analysis */}
        <div className="grid gap-6 xl:grid-cols-5">
          <Panel number={1} title="Resume Analysis (AI)" className="xl:col-span-2"
            subtitle="Keywords extracted from your resume by the AI career agent"
            actions={<ResumeUploader compact />}>
            {!resume ? (
              <Alert tone="info" title="No resume uploaded yet">
                Upload your resume (PDF or DOCX). The AI agent will read it, extract your keywords and find matching jobs.
              </Alert>
            ) : (
              <>
                <table className="mb-3 w-full text-sm">
                  <tbody>
                    <tr><th className="w-36 py-1 text-left font-semibold text-text-muted">Resume</th><td>{resume.label} {resume.is_primary && <Badge tone="info">Primary</Badge>}</td></tr>
                    <tr><th className="py-1 text-left font-semibold text-text-muted">Status</th><td><Badge tone={STATUS_TONE[resume.status]}>{processing ? "AI analysis in progress…" : label(resume.status)}</Badge></td></tr>
                    <tr><th className="py-1 text-left font-semibold text-text-muted">Analysed</th><td>{resume.processed_at ? dateTime(resume.processed_at) : "—"}</td></tr>
                    <tr><th className="py-1 text-left font-semibold text-text-muted">Keywords found</th><td>{d.keywords.length}</td></tr>
                  </tbody>
                </table>
                {resume.status_detail && <Alert tone="warning" className="mb-3">{resume.status_detail}</Alert>}
                {resume.model_name?.startsWith("mock") && <Alert tone="warning" className="mb-3">Development mode: analysed by the mock provider, not a real AI model.</Alert>}
                <KeywordList keywords={d.keywords} />
                {resume.pending_facts > 0 && (
                  <Alert tone="info" className="mt-3" title={`${resume.pending_facts} extracted detail(s) awaiting your confirmation`}>
                    Confirm your experience and education so the AI can write accurate cover letters.{" "}
                    <Link href={`/candidate/analysis?resume=${resume.id}`} className="font-semibold underline">Confirm now</Link>
                  </Alert>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <LinkButton href={`/candidate/analysis?resume=${resume.id}`} variant="secondary" className="h-8 px-3">Full analysis</LinkButton>
                  <a href="/api/v1/candidate/career-agent/resume.docx" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border-strong bg-surface px-3 text-sm font-medium shadow-sm hover:bg-surface-muted">
                    <Download className="h-3.5 w-3.5" aria-hidden />Download updated resume (.docx)
                  </a>
                </div>
              </>
            )}
          </Panel>

          {/* 2. Missing keywords */}
          <Panel number={2} title="Missing Keywords" className="xl:col-span-3" subtitle="Keywords employers ask for that your resume does not contain">
            {resume ? <MissingKeywordsTable items={d.missing_keywords} limit={8} /> : <p className="text-sm text-text-muted">Available after your resume is analysed.</p>}
          </Panel>
        </div>

        {/* 3. Recommended jobs */}
        <Panel number={3} title="Recommended Jobs" subtitle="Ranked by how well each job matches your resume keywords"
          actions={<Link href="/candidate/analysis" className="text-sm font-semibold text-primary underline">View all matches</Link>}>
          <KeywordJobsTable jobs={d.recommended}
            emptyText={resume ? "No open jobs match your resume keywords right now. New jobs appear here automatically." : "Upload a resume to get job recommendations."} />
        </Panel>

        {/* 4. Application tracker */}
        <Panel number={4} title="Application Tracker" subtitle={`Live status of every application · refreshes every ${LIVE_INTERVAL_MS / 1000} seconds`}
          actions={<Link href="/candidate/applications" className="text-sm font-semibold text-primary underline">Open tracker</Link>}>
          {d.applications.length === 0 ? (
            <p className="text-sm text-text-muted">You haven&apos;t applied to any jobs yet. Pick a recommended job above and use <strong>Cover letter &amp; apply</strong>.</p>
          ) : (
            <div className={table.wrap}>
              <table className={table.table}>
                <caption className="sr-only">Application tracker</caption>
                <thead><tr>
                  <th className={table.th}>Job title</th><th className={table.th}>Company</th><th className={table.th}>Applied on</th>
                  <th className={table.th}>Status</th><th className={table.th}>Progress</th><th className={table.th}>Last update</th>
                  <th className={table.th}>Next interview</th><th className={cn(table.th, "text-right")}>Details</th>
                </tr></thead>
                <tbody>
                  {d.applications.map((a) => (
                    <tr key={a.id}>
                      <td className={cn(table.td, "font-semibold")}>{a.job?.title ?? "—"}</td>
                      <td className={table.td}>{a.job?.company ?? "—"}</td>
                      <td className={table.td}>{date(a.submitted_at)}</td>
                      <td className={table.td}><Badge tone={STATUS_TONE[a.status]}>{STATUS_TEXT[a.status] ?? label(a.status)}</Badge></td>
                      <td className={table.td}>
                        <StageTracker stages={a.stages} compact />
                        <span className="text-xs text-text-muted">{a.closed && a.status !== "hired" ? `Closed (${STATUS_TEXT[a.status] ?? label(a.status)})` : a.current_stage}</span>
                      </td>
                      <td className={table.td}>{timeAgo(a.last_update_at, now)}</td>
                      <td className={table.td}>{a.next_interview ? dateTime(a.next_interview.starts_at) : "—"}</td>
                      <td className={cn(table.td, "text-right")}><Link href={`/candidate/applications/${a.id}`} className="text-primary underline">Track</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <div className="grid gap-6 lg:grid-cols-2">
          {/* 5. Pipeline */}
          <Panel number={5} title="Application Pipeline" subtitle="Number of applications at each status">
            <ul className="space-y-3" aria-label="Applications by status">
              {d.pipeline.map((p) => {
                const share = k.applications_total ? Math.round((100 * p.count) / k.applications_total) : 0;
                return (
                  <li key={p.status}>
                    <div className="mb-1 flex items-center justify-between text-sm">
                      <span>{STATUS_TEXT[p.status] ?? label(p.status)}</span>
                      <span className="font-semibold tabular-nums">{p.count} <span className="font-normal text-text-muted">· {share}%</span></span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-surface-muted" aria-hidden>
                      <div className="h-full rounded-full bg-primary" style={{ width: `${p.count ? Math.max(3, share) : 0}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </Panel>

          {/* 6. Interviews */}
          <Panel number={6} title="Upcoming Interviews" subtitle="Scheduled by employers">
            {d.interviews.length === 0 ? <p className="text-sm text-text-muted">No interviews scheduled.</p> : (
              <div className={table.wrap}><table className={table.table}>
                <caption className="sr-only">Upcoming interviews</caption>
                <thead><tr><th className={table.th}>Date &amp; time</th><th className={table.th}>Job</th><th className={table.th}>Duration</th><th className={table.th}>Location / link</th></tr></thead>
                <tbody>
                  {d.interviews.map((i) => (
                    <tr key={i.application_id + i.starts_at}>
                      <td className={cn(table.td, "font-semibold")}>{dateTime(i.starts_at)}</td>
                      <td className={table.td}><Link href={`/candidate/applications/${i.application_id}`} className="text-primary underline">{i.job_title}</Link><span className="block text-xs text-text-muted">{i.company}</span></td>
                      <td className={table.td}>{i.duration_minutes} min</td>
                      <td className={cn(table.td, "break-all")}>{i.location_or_link ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </Panel>

          {/* 7. Cover letters */}
          <Panel number={7} title="Cover Letters" subtitle="Latest draft per job · type /humanize in the editor to make it sound natural">
            {d.cover_letters.length === 0 ? <p className="text-sm text-text-muted">No cover letters yet. Choose a recommended job and click <strong>Cover letter &amp; apply</strong>.</p> : (
              <div className={table.wrap}><table className={table.table}>
                <caption className="sr-only">Cover letter drafts</caption>
                <thead><tr><th className={table.th}>Job</th><th className={table.th}>Version</th><th className={table.th}>Written by</th><th className={table.th}>Status</th><th className={table.th}><span className="sr-only">Open</span></th></tr></thead>
                <tbody>
                  {d.cover_letters.map((l) => (
                    <tr key={l.job_id}>
                      <td className={table.td}><span className="font-semibold">{l.job_title}</span><span className="block text-xs text-text-muted">{l.company} · {l.words} words · {timeAgo(l.updated_at, now)}</span></td>
                      <td className={table.td}>v{l.version}</td>
                      <td className={table.td}>{l.generated_by ? "AI" : "You"}</td>
                      <td className={table.td}>
                        {l.submitted ? <Badge tone="success">Submitted</Badge> : <Badge>Draft</Badge>}
                        {l.unsupported_claims > 0 && <Badge tone="warning" className="ml-1">{l.unsupported_claims} to check</Badge>}
                      </td>
                      <td className={cn(table.td, "text-right")}>{!l.submitted && <Link href={`/candidate/apply/${l.job_id}`} className="text-primary underline">Edit</Link>}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </Panel>

          {/* 8. Saved jobs */}
          <Panel number={8} title="Saved Jobs" subtitle="Jobs you bookmarked">
            {d.saved_jobs.length === 0 ? <p className="text-sm text-text-muted">No saved jobs. Use <strong>Save</strong> on any job posting.</p> : (
              <ul className="divide-y divide-border text-sm">
                {d.saved_jobs.map((j) => (
                  <li key={j.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span><Link href={`/jobs/${j.id}`} className="font-semibold text-primary hover:underline">{j.title}</Link><span className="block text-xs text-text-muted">{j.company} · {location(j.location_city, j.location_country, j.work_arrangement)}</span></span>
                    <Link href={`/candidate/apply/${j.id}?ai=1`} className="text-primary underline">Apply</Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {/* 9. Profile completeness */}
          <Panel number={9} title="Profile Completeness" subtitle="A complete profile improves matches and cover letters"
            actions={<Link href="/candidate/profile" className="text-sm font-semibold text-primary underline">Edit profile</Link>}>
            <Meter value={c.completeness.percent} />
            <ul className="mt-3 space-y-1.5 text-sm">
              {Object.entries(c.completeness.checks).map(([key, done]) => (
                <li key={key} className="flex items-center gap-2">
                  {done ? <CheckCircle2 className="h-4 w-4 text-success" aria-hidden /> : <Circle className="h-4 w-4 text-text-muted" aria-hidden />}
                  {done ? <span>{CHECK_LABELS[key]?.text}</span> : <Link className="text-primary underline" href={CHECK_LABELS[key]?.href ?? "#"}>{CHECK_LABELS[key]?.text}</Link>}
                  <span className="sr-only">{done ? "(done)" : "(to do)"}</span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-text-muted">{c.skills_confirmed} confirmed skill(s) · {d.keywords.length} resume keyword(s)</p>
          </Panel>

          {/* 10. Activity */}
          <Panel number={10} title="Recent Activity" subtitle="Your latest actions and status changes">
            {d.activity.length === 0 ? <p className="text-sm text-text-muted">No activity yet.</p> : (
              <div className={table.wrap}><table className={table.table}>
                <caption className="sr-only">Recent activity</caption>
                <thead><tr><th className={table.th}>When</th><th className={table.th}>Type</th><th className={table.th}>Event</th></tr></thead>
                <tbody>
                  {d.activity.map((a, i) => (
                    <tr key={i}>
                      <td className={cn(table.td, "whitespace-nowrap text-xs text-text-muted")} title={dateTime(a.at)}>{timeAgo(a.at, now)}</td>
                      <td className={cn(table.td, "text-xs")}>{ACTIVITY_LABEL[a.kind] ?? label(a.kind)}</td>
                      <td className={table.td}>{a.link ? <Link href={a.link} className="hover:underline">{a.text}</Link> : a.text}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </Panel>
        </div>

        {/* 11. Notifications */}
        <Panel number={11} title="Notifications" subtitle={`${k.unread_notifications} unread`}
          actions={<Link href="/notifications" className="text-sm font-semibold text-primary underline">View all</Link>}>
          {d.notifications.length === 0 ? <p className="text-sm text-text-muted">No notifications.</p> : (
            <ul className="divide-y divide-border text-sm">
              {d.notifications.map((n) => (
                <li key={n.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                  <span>
                    {!n.read && <Badge tone="info" className="mr-1.5">New</Badge>}
                    {n.link ? <Link href={n.link} className="font-semibold hover:underline">{n.title}</Link> : <span className="font-semibold">{n.title}</span>}
                    <span className="block text-xs text-text-muted">{n.body}</span>
                  </span>
                  <span className="text-xs text-text-muted">{timeAgo(n.at, now)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
