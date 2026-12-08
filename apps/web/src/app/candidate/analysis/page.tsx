"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { KeywordJobsTable, KeywordList, MissingKeywordsTable, ResumeUploader, useRefreshAgent } from "@/components/career-agent";
import { useToast } from "@/components/providers";
import { Alert, Badge, Button, cn, ErrorState, Field, LoadingBlock, Panel, Select } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { dateTime, label, STATUS_TONE } from "@/lib/format";
import type { Analysis, ResumeDetail } from "@/lib/types";

const STEPS = ["Upload resume", "AI analysis", "Matching jobs", "Missing keywords", "Cover letter"];

function Steps({ current }: { current: number }) {
  return (
    <ol className="mb-6 grid grid-cols-2 border border-border bg-surface text-sm sm:grid-cols-5" aria-label="Career agent steps">
      {STEPS.map((s, i) => (
        <li key={s} aria-current={i === current ? "step" : undefined}
          className={cn("border-b border-r border-border px-3 py-2 sm:border-b-0", i < current ? "bg-success-soft text-success" : i === current ? "bg-primary text-on-primary" : "text-text-muted")}>
          <span className="font-bold">Step {i + 1}</span><span className="block text-xs">{s}{i < current ? " — done" : ""}</span>
        </li>
      ))}
    </ol>
  );
}

function AnalysisInner() {
  const params = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const refresh = useRefreshAgent();
  const resumeId = params.get("resume");
  const [jobForLetter, setJobForLetter] = useState("");
  const analysis = useQuery({
    queryKey: ["analysis", resumeId],
    queryFn: () => api<Analysis>(`/candidate/career-agent/analysis?limit=30${resumeId ? `&resume_id=${resumeId}` : ""}`),
    refetchInterval: (q) => (q.state.data?.resume && ["queued", "processing"].includes(q.state.data.resume.status) ? 2500 : false),
  });

  // One click: add every detail the resume explicitly states (high confidence) to the profile.
  const confirmStated = useMutation({
    mutationFn: async (id: string) => {
      const detail = await api<ResumeDetail>(`/candidate/resumes/${id}`);
      const accept = detail.facts
        .filter((f) => f.status === "stated" && (f.confidence ?? 0) >= 0.5 && f.fact_type !== "certification")
        .map((f) => f.id);
      return api<{ applied: number; skipped: number }>(`/candidate/resumes/${id}/review`, { method: "POST", body: { accept, reject: [] } });
    },
    onSuccess: (r) => { refresh(); toast(`Added ${r.applied} detail(s) from your resume to your profile.`); },
    onError: (e) => toast(errorMessage(e), "danger"),
  });

  if (analysis.isLoading) return <LoadingBlock label="Analysing your resume" />;
  if (analysis.isError) return <ErrorState error={analysis.error} onRetry={() => analysis.refetch()} />;
  const a = analysis.data!;
  const r = a.resume;
  const processing = !!r && ["queued", "processing"].includes(r.status);
  const letterJobs = a.jobs.filter((j) => !j.job.external_apply_url); // external jobs apply on the employer's site
  const step = !r ? 0 : processing || r.status === "failed" ? 1 : a.jobs.length === 0 ? 2 : a.missing_keywords.length > 0 ? 3 : 4;

  return (
    <>
      <div className="mb-4 border-b-2 border-primary pb-3">
        <h1 className="text-xl font-bold">Resume Analysis — AI Career Agent</h1>
        <p className="text-sm text-text-muted">
          The agent reads your resume, extracts keywords, searches open jobs against them, asks you about missing keywords, and writes a tailored cover letter.
        </p>
      </div>
      <Steps current={step} />

      <div className="space-y-6">
        <Panel number={1} title="Upload Resume" subtitle="PDF or DOCX, up to 10 MB"
          actions={<Link href="/candidate/resumes" className="text-sm font-semibold text-primary underline">Manage resumes</Link>}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="text-sm">
              {r ? (
                <>
                  <p><span className="text-text-muted">Analysing:</span> <strong>{r.label}</strong> {r.is_primary && <Badge tone="info">Primary</Badge>}</p>
                  <p className="mt-1"><span className="text-text-muted">Status:</span> <Badge tone={STATUS_TONE[r.status]}>{processing ? "AI analysis in progress…" : label(r.status)}</Badge>
                    {r.processed_at && <span className="ml-2 text-xs text-text-muted">analysed {dateTime(r.processed_at)}</span>}</p>
                </>
              ) : <p>No resume uploaded yet. Upload one to start.</p>}
            </div>
            <ResumeUploader onUploaded={(res) => router.replace(`/candidate/analysis?resume=${res.id}`)} />
          </div>
          {r?.status === "failed" && <Alert tone="danger" className="mt-3" title="We couldn't read this resume">{r.status_detail ?? "Try another file."}</Alert>}
        </Panel>

        <Panel number={2} title="AI Analysis Results" subtitle={`${a.keywords.length} keyword(s) found in your resume and profile`}>
          {processing ? <LoadingBlock label="AI is reading your resume" /> : (
            <>
              {r?.model_name?.startsWith("mock") && <Alert tone="warning" className="mb-3">Development mode: extracted by the deterministic mock provider, not a real AI model.</Alert>}
              {r?.status_detail && r.status !== "failed" && <Alert tone="info" className="mb-3">{r.status_detail}</Alert>}
              <KeywordList keywords={a.keywords} />
              {r && r.pending_facts > 0 && (
                <div className="mt-4 border border-info/40 bg-info-soft p-3 text-sm">
                  <p className="font-semibold">Confirm your resume details</p>
                  <p className="mt-1">
                    The AI found {r.pending_facts} detail(s) (skills, experience, education) that are not on your profile yet. Cover letters only use
                    confirmed details, so nothing is invented.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" loading={confirmStated.isPending} onClick={() => confirmStated.mutate(r.id)}>Confirm details stated in my resume</Button>
                    <Link href={`/candidate/resumes/${r.id}`} className="inline-flex h-8 items-center px-2 text-sm text-primary underline">Review one by one</Link>
                  </div>
                </div>
              )}
            </>
          )}
        </Panel>

        <Panel number={3} title="Matching Jobs" subtitle="Open jobs ranked by keyword match with your resume">
          {processing ? <p className="text-sm text-text-muted">Waiting for the analysis to finish…</p> : (
            <KeywordJobsTable jobs={a.jobs} emptyText={r ? "No open jobs match your resume keywords right now." : "Upload a resume first."} />
          )}
        </Panel>

        <Panel number={4} title="Missing Keywords" subtitle="Keywords matching jobs ask for that your resume doesn't mention"
          actions={<a href="/api/v1/candidate/career-agent/resume.docx" className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary underline"><Download className="h-3.5 w-3.5" aria-hidden />Download updated resume (.docx)</a>}>
          {processing || !r ? <p className="text-sm text-text-muted">Available after the analysis.</p> : <MissingKeywordsTable items={a.missing_keywords} />}
        </Panel>

        <Panel number={5} title="Write Cover Letter with AI" subtitle="Tailored to the job description, your resume and your contact details">
          {letterJobs.length === 0 ? <p className="text-sm text-text-muted">Choose from matching jobs once they appear above.</p> : (
            <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); router.push(`/candidate/apply/${jobForLetter || letterJobs[0]!.job.id}?ai=1`); }}>
              <div className="min-w-72">
                <Field label="Job">{(f) => (
                  <Select {...f} value={jobForLetter || letterJobs[0]!.job.id} onChange={(e) => setJobForLetter(e.target.value)}>
                    {letterJobs.map((j) => <option key={j.job.id} value={j.job.id}>{j.job.title} — {j.job.company} ({j.score}% match)</option>)}
                  </Select>
                )}</Field>
              </div>
              <Button type="submit"><Sparkles className="h-4 w-4" aria-hidden />Write cover letter with AI</Button>
            </form>
          )}
          <div className="mt-4 border border-border bg-surface-muted p-3 text-sm">
            <p className="font-semibold">Editor commands</p>
            <ul className="mt-1 list-disc pl-5">
              <li><code>/generate</code> writes a new letter from your resume and the job description</li>
              <li><code>/humanize</code> rewrites it so it sounds natural and personal</li>
              <li><code>/shorter</code> shortens it · <code>/formal</code> makes it more formal</li>
            </ul>
            <p className="mt-1 text-xs text-text-muted">Type a command on its own line in the letter and press Enter, or use the toolbar buttons (Ctrl+Shift+H = humanize).</p>
          </div>
        </Panel>
      </div>
    </>
  );
}

export default function ResumeAnalysisPage() {
  return (
    <Suspense fallback={<LoadingBlock />}>
      <AnalysisInner />
    </Suspense>
  );
}
