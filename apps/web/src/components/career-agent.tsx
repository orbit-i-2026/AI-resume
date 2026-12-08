"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import Link from "next/link";
import { useRef, useState, type ChangeEvent } from "react";
import { api, errorMessage } from "@/lib/api";
import { label, location, salary } from "@/lib/format";
import type { Keyword, KeywordJob, MissingKeyword, Resume } from "@/lib/types";
import { useToast } from "./providers";
import { Alert, Badge, Button, cn, Meter, table } from "./ui";

const MAX_MB = 10;

/** Invalidate everything the career agent feeds (dashboard, analysis, recommendations, profile). */
export function useRefreshAgent() {
  const qc = useQueryClient();
  return () => {
    for (const key of ["dashboard", "analysis", "recommendations", "profile", "resumes"]) qc.invalidateQueries({ queryKey: [key] });
  };
}

export function ResumeUploader({ onUploaded, compact }: { onUploaded?: (r: Resume) => void; compact?: boolean }) {
  const toast = useToast();
  const refresh = useRefreshAgent();
  const ref = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const upload = useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      return api<Resume>("/candidate/resumes", { method: "POST", formData: fd });
    },
    onSuccess: (r) => {
      refresh();
      toast(r.status === "completed" ? "Resume uploaded and analysed." : "Resume uploaded. AI analysis has started.");
      onUploaded?.(r);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  function pick(file: File | undefined) {
    setError(null);
    if (!file) return;
    if (!/\.(pdf|docx)$/i.test(file.name)) return setError("Only PDF and DOCX files are supported.");
    if (file.size > MAX_MB * 1024 * 1024) return setError(`The file exceeds the ${MAX_MB} MB limit.`);
    upload.mutate(file);
  }
  return (
    <div>
      <input ref={ref} type="file" className="sr-only" aria-label="Resume file (PDF or DOCX)"
        accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        onChange={(e: ChangeEvent<HTMLInputElement>) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
      <Button variant={compact ? "secondary" : "primary"} size={compact ? "sm" : "md"} loading={upload.isPending} onClick={() => ref.current?.click()}>
        <Upload className="h-4 w-4" aria-hidden />{upload.isPending ? "Uploading…" : "Upload resume (PDF/DOCX)"}
      </Button>
      {error && <Alert tone="danger" className="mt-2">{error}</Alert>}
    </div>
  );
}

const SOURCE_LABEL: Record<Keyword["source"], string> = { resume: "From resume", profile: "From profile", added: "Added by you" };

export function KeywordList({ keywords }: { keywords: Keyword[] }) {
  if (keywords.length === 0) return <p className="text-sm text-text-muted">No keywords found yet. Upload a resume to extract them.</p>;
  return (
    <>
      <ul className="flex flex-wrap gap-1.5" aria-label="Resume keywords">
        {keywords.map((k) => (
          <li key={k.name} title={SOURCE_LABEL[k.source]}
            className={cn("border px-2 py-0.5 text-xs", k.source === "added" ? "border-success bg-success-soft text-success" : k.source === "profile" ? "border-info/40 bg-info-soft text-info" : "border-border-strong bg-surface-muted")}>
            {k.name}<span className="sr-only"> ({SOURCE_LABEL[k.source]})</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-text-muted">
        Legend: grey = found in your resume · blue = confirmed on your profile · green = added by you from missing keywords.
      </p>
    </>
  );
}

const IMPORTANCE: Record<MissingKeyword["importance"], { text: string; tone: "danger" | "warning" | "neutral" }> = {
  high: { text: "High — required", tone: "danger" },
  medium: { text: "Medium — preferred", tone: "warning" },
  low: { text: "Low — mentioned", tone: "neutral" },
};

/** Asks the candidate to add keywords the matching jobs want but their resume lacks. Only true skills should be added. */
export function MissingKeywordsTable({ items, limit }: { items: MissingKeyword[]; limit?: number }) {
  const toast = useToast();
  const refresh = useRefreshAgent();
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const add = useMutation({
    mutationFn: (keywords: string[]) => api<{ added: string[] }>("/candidate/career-agent/keywords", { method: "POST", body: { keywords } }),
    onSuccess: (r) => {
      setSelected(new Set());
      refresh();
      toast(r.added.length ? `Added to your resume profile: ${r.added.join(", ")}.` : "Those keywords were already on your profile.");
    },
    onError: (e) => toast(errorMessage(e), "danger"),
  });
  const rows = items.filter((m) => !skipped.has(m.name)).slice(0, limit);
  if (rows.length === 0) {
    return <p className="text-sm text-text-muted">No missing keywords. Your resume covers the keywords that your matching jobs ask for.</p>;
  }
  const toggle = (name: string) => setSelected((s) => { const n = new Set(s); if (n.has(name)) n.delete(name); else n.add(name); return n; });
  return (
    <>
      <p className="mb-3 text-sm">
        Matching jobs ask for these keywords, but your resume doesn&apos;t mention them. <strong>Add only the ones you genuinely have</strong>.
        Added keywords go into your profile skills, your match scores and your updated resume download.
      </p>
      <div className={table.wrap}>
        <table className={table.table}>
          <caption className="sr-only">Missing keywords</caption>
          <thead><tr>
            <th className={cn(table.th, "w-8")}><span className="sr-only">Select</span></th>
            <th className={table.th}>Keyword</th><th className={table.th}>Importance</th>
            <th className={table.th}>Asked for by</th><th className={cn(table.th, "text-right")}>Action</th>
          </tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.name}>
                <td className={table.td}><input type="checkbox" aria-label={`Select ${m.name}`} checked={selected.has(m.name)} onChange={() => toggle(m.name)} /></td>
                <td className={cn(table.td, "font-semibold")}>{m.name}</td>
                <td className={table.td}><Badge tone={IMPORTANCE[m.importance].tone}>{IMPORTANCE[m.importance].text}</Badge></td>
                <td className={table.td}>
                  {m.job_count} job{m.job_count === 1 ? "" : "s"}
                  <span className="block text-xs text-text-muted">{m.jobs.map((j) => j.title).join(", ")}</span>
                </td>
                <td className={cn(table.td, "whitespace-nowrap text-right")}>
                  <Button size="sm" variant="secondary" disabled={add.isPending} onClick={() => add.mutate([m.name])}>Yes, I have it — add</Button>{" "}
                  <Button size="sm" variant="ghost" onClick={() => setSkipped((s) => new Set(s).add(m.name))}>Skip</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {selected.size > 0 && (
        <div className="mt-3 flex items-center gap-3">
          <Button size="sm" loading={add.isPending} onClick={() => add.mutate([...selected])}>Add {selected.size} selected keyword{selected.size === 1 ? "" : "s"}</Button>
          <span className="text-xs text-text-muted">By adding, you confirm you have these skills.</span>
        </div>
      )}
    </>
  );
}

export function KeywordJobsTable({ jobs, emptyText }: { jobs: KeywordJob[]; emptyText?: string }) {
  if (jobs.length === 0) return <p className="text-sm text-text-muted">{emptyText ?? "No jobs match your resume keywords yet."}</p>;
  return (
    <div className={table.wrap}>
      <table className={table.table}>
        <caption className="sr-only">Jobs matching your resume keywords</caption>
        <thead><tr>
          <th className={table.th}>Job title</th><th className={table.th}>Company</th><th className={table.th}>Location / type</th>
          <th className={table.th}>Keyword match</th><th className={table.th}>Matched keywords</th>
          <th className={table.th}>Missing</th><th className={cn(table.th, "text-right")}>Actions</th>
        </tr></thead>
        <tbody>
          {jobs.map((r) => {
            const missing = [...r.missing_required, ...r.missing_preferred];
            const pay = salary(r.job.salary_min, r.job.salary_max, r.job.salary_currency);
            return (
              <tr key={r.job.id}>
                <td className={table.td}>
                  <Link href={`/jobs/${r.job.id}`} className="font-semibold text-primary hover:underline">{r.job.title}</Link>
                  {pay && <span className="block text-xs text-text-muted">{pay}</span>}
                </td>
                <td className={table.td}>{r.job.company}{r.job.company_verified && <Badge tone="success" className="ml-1">Verified</Badge>}</td>
                <td className={table.td}>
                  {location(r.job.location_city, r.job.location_country, r.job.work_arrangement)}
                  <span className="block text-xs text-text-muted">{label(r.job.employment_type)}</span>
                </td>
                <td className={table.td}>
                  <Meter value={r.score} />
                  <span className="text-xs text-text-muted">Keywords {r.keyword_score}% · Profile {r.relevance_score}/100</span>
                </td>
                <td className={cn(table.td, "max-w-56 text-xs")}>{r.matched_keywords.join(", ") || "—"}</td>
                <td className={cn(table.td, "max-w-48 text-xs")}>
                  {missing.length ? <span className="text-danger">{missing.join(", ")}</span> : <span className="text-success">None</span>}
                </td>
                <td className={cn(table.td, "whitespace-nowrap text-right")}>
                  {r.job.external_apply_url ? (
                    <a href={r.job.external_apply_url} target="_blank" rel="noopener noreferrer nofollow" className="text-sm text-primary underline">Apply on site</a>
                  ) : (
                    <Link href={`/candidate/apply/${r.job.id}?ai=1`} className="inline-flex h-8 items-center rounded-md bg-primary px-3 text-sm font-medium text-on-primary hover:bg-primary-hover">
                      Cover letter &amp; apply
                    </Link>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
