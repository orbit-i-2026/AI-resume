"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Sparkles, Wand2 } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useToast } from "@/components/providers";
import { Alert, Badge, Button, ConfirmDialog, ErrorState, Field, LoadingBlock, Meter, Panel, Select, Textarea } from "@/components/ui";
import { api, ApiError, errorMessage, newIdempotencyKey } from "@/lib/api";
import type { Application, CoverLetter, Preview } from "@/lib/types";

type Command = "generate" | "humanize" | "shorter" | "formal";
const COMMANDS: { cmd: Command; help: string }[] = [
  { cmd: "generate", help: "Write a new letter from your resume and the job description" },
  { cmd: "humanize", help: "Make it sound natural and personal" },
  { cmd: "shorter", help: "Make it shorter" },
  { cmd: "formal", help: "Make it more formal" },
];
const REWRITE_MODE: Record<Exclude<Command, "generate">, "humanize" | "shorten" | "formal"> = {
  humanize: "humanize", shorter: "shorten", formal: "formal",
};

/** The slash command typed on the caret's line, e.g. "/hum" -> "hum". */
function slashAtCaret(text: string, caret: number): { query: string; start: number } | null {
  const start = text.lastIndexOf("\n", caret - 1) + 1;
  const line = text.slice(start, caret);
  const m = /^\s*\/([a-z]*)$/i.exec(line);
  return m ? { query: (m[1] ?? "").toLowerCase(), start } : null;
}

function ApplyInner() {
  const { jobId } = useParams<{ jobId: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  const preview = useQuery({ queryKey: ["preview", jobId], queryFn: () => api<Preview>(`/candidate/applications/preview?job_id=${jobId}`) });
  // Edited values override what the server returned; until edited, show the saved draft / primary resume.
  const [letterEdit, setLetter] = useState<string | null>(null);
  const [draftState, setDraft] = useState<CoverLetter | null>(null);
  const [resumeChoice, setResumeId] = useState<string | null>(null);
  const draft = draftState ?? preview.data?.cover_letter_draft ?? null;
  const letter = letterEdit ?? draft?.content ?? "";
  const resumeId = resumeChoice ?? preview.data?.resumes[0]?.id ?? "";
  const [tone, setTone] = useState("professional");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [approved, setApproved] = useState(false);
  const [slash, setSlash] = useState<string | null>(null);
  const [lastChanges, setLastChanges] = useState<string[]>([]);
  const [aiError, setAiError] = useState<ApiError | null>(null);
  const idempotencyKey = useRef(newIdempotencyKey()); // stable across retries of this submission
  const textRef = useRef<HTMLTextAreaElement>(null);
  const autoStarted = useRef(false);

  const onAiError = (e: unknown) => {
    if (e instanceof ApiError) setAiError(e);
    toast(errorMessage(e), "danger");
  };
  const generate = useMutation({
    mutationFn: () => api<CoverLetter>(`/candidate/jobs/${jobId}/cover-letters/generate`, { method: "POST", body: { tone } }),
    onSuccess: (d) => { setAiError(null); setDraft(d); setLetter(d.content); setLastChanges([]); toast(`AI cover letter written (version ${d.version_number}).`); },
    onError: onAiError,
  });
  const rewrite = useMutation({
    mutationFn: (v: { content: string; mode: "humanize" | "shorten" | "formal" }) =>
      api<CoverLetter>(`/candidate/jobs/${jobId}/cover-letters/rewrite`, { method: "POST", body: v }),
    onSuccess: (d) => { setAiError(null); setDraft(d); setLetter(d.content); setLastChanges(d.changes ?? []); toast(`Rewritten (version ${d.version_number}).`); },
    onError: onAiError,
  });
  const saveDraft = useMutation({
    mutationFn: () => api<CoverLetter>(`/candidate/jobs/${jobId}/cover-letters`, { method: "POST", body: { content: letter } }),
    onSuccess: (d) => { setDraft(d); qc.invalidateQueries({ queryKey: ["dashboard"] }); toast(`Saved as version ${d.version_number}.`); },
    onError: (e) => toast(errorMessage(e), "danger"),
  });
  const submit = useMutation({
    mutationFn: async () => {
      let current = draft;
      if (letter.trim() && (!draft || draft.content !== letter)) current = await api<CoverLetter>(`/candidate/jobs/${jobId}/cover-letters`, { method: "POST", body: { content: letter } });
      return api<Application>("/candidate/applications", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey.current },
        body: { job_id: jobId, resume_id: resumeId || null, cover_letter_draft_id: letter.trim() ? current?.id ?? null : null, confirm: true },
      });
    },
    onSuccess: (app) => {
      for (const key of ["applications", "dashboard", "analysis", "recommendations"]) qc.invalidateQueries({ queryKey: [key] });
      toast("Application submitted. Track it live on your dashboard.");
      router.push(`/candidate/applications/${app.id}`);
    },
    onError: (e) => { setConfirmOpen(false); toast(errorMessage(e), "danger"); if (e instanceof ApiError && e.code === "duplicate_application") preview.refetch(); },
  });
  const busy = generate.isPending || rewrite.isPending;

  // Arriving from "Cover letter & apply": draft a letter automatically if there is none yet.
  const p = preview.data;
  useEffect(() => {
    if (autoStarted.current || !p || search.get("ai") !== "1") return;
    if (p.already_applied || p.external_apply_url || p.cover_letter_draft) return;
    autoStarted.current = true;
    generate.mutate();
  }, [p, search, generate]);

  function run(cmd: Command, content: string = letter) {
    setSlash(null);
    if (cmd === "generate") return generate.mutate();
    if (content.trim().length < 50) {
      toast("Write or generate a letter first (at least 50 characters), then use /" + cmd + ".", "danger");
      return;
    }
    rewrite.mutate({ content, mode: REWRITE_MODE[cmd] });
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "h") {
      e.preventDefault();
      return run("humanize");
    }
    if (e.key !== "Enter" && e.key !== "Tab") return;
    const el = e.currentTarget;
    const hit = slashAtCaret(el.value, el.selectionStart);
    if (!hit) return;
    const matches = COMMANDS.filter((c) => c.cmd.startsWith(hit.query));
    const exact = COMMANDS.find((c) => c.cmd === hit.query) ?? (matches.length === 1 ? matches[0] : undefined);
    if (!exact) {
      if (e.key === "Enter" && hit.query) { e.preventDefault(); toast(`Unknown command /${hit.query}. Try /humanize, /shorter, /formal or /generate.`, "danger"); }
      return;
    }
    e.preventDefault();
    // Remove the command line from the letter, then run it on the remaining text.
    const before = el.value.slice(0, hit.start).replace(/\n$/, "");
    const after = el.value.slice(el.selectionStart).replace(/^\n/, "");
    const cleaned = [before, after].filter(Boolean).join("\n");
    setLetter(cleaned);
    run(exact.cmd, cleaned);
  }

  if (preview.isLoading) return <LoadingBlock />;
  if (preview.isError) return <ErrorState error={preview.error} />;
  if (!p) return null;
  if (p.already_applied) return <Alert tone="info" title="You already applied to this job">Track it on your <Link className="underline" href="/candidate/applications">Application Tracker</Link>.</Alert>;
  if (p.external_apply_url) return <Alert tone="info" title="External application">This employer accepts applications on <a className="underline" href={p.external_apply_url} rel="noopener noreferrer nofollow" target="_blank">their own site</a>.</Alert>;
  const claims = draft && draft.content === letter ? draft.unsupported_claims : null;
  const isMock = draft?.generated_by?.startsWith("mock");
  const words = letter.trim() ? letter.trim().split(/\s+/).length : 0;
  const slashMatches = slash != null ? COMMANDS.filter((c) => c.cmd.startsWith(slash)) : [];
  const ex = p.match.explanation;

  return (
    <>
      <div className="mb-4 border-b-2 border-primary pb-3">
        <h1 className="text-xl font-bold">Apply: {p.job.title}</h1>
        <p className="text-sm text-text-muted">{p.job.company.name} · Review everything below. Nothing is sent until you confirm.</p>
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Panel number={1} title="Cover Letter" subtitle="Written by AI from your confirmed resume details, the job description and your contact information">
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-40">
                <Field label="Tone">{(a) => <Select {...a} value={tone} onChange={(e) => setTone(e.target.value)}><option value="professional">Professional</option><option value="warm">Warm</option><option value="concise">Concise</option></Select>}</Field>
              </div>
              <Button onClick={() => run("generate")} loading={generate.isPending} disabled={busy}><Sparkles className="h-4 w-4" aria-hidden />{draft ? "Regenerate with AI" : "Write with AI"}</Button>
              <Button variant="secondary" onClick={() => run("humanize")} loading={rewrite.isPending && rewrite.variables?.mode === "humanize"} disabled={busy || !letter.trim()} title="Ctrl+Shift+H">
                <Wand2 className="h-4 w-4" aria-hidden />/humanize
              </Button>
              <Button variant="secondary" size="md" onClick={() => run("shorter")} disabled={busy || !letter.trim()}>/shorter</Button>
              <Button variant="secondary" size="md" onClick={() => run("formal")} disabled={busy || !letter.trim()}>/formal</Button>
            </div>
            {aiError?.code === "profile_incomplete" && (
              <Alert tone="warning" className="mt-3" title="Confirm your resume details first">
                The AI only uses details you have confirmed, so it never invents experience.{" "}
                <Link className="font-semibold underline" href="/candidate/analysis">Open Resume Analysis</Link> and click “Confirm details stated in my resume”.
              </Alert>
            )}
            {aiError?.code === "consent_required" && (
              <Alert tone="warning" className="mt-3" title="AI processing is turned off">
                Enable AI processing in <Link className="font-semibold underline" href="/settings">Settings → Privacy</Link>, or write the letter yourself.
              </Alert>
            )}
            {isMock && <Alert tone="warning" className="mt-3">Development mode: written by the deterministic mock provider, not a real AI model.</Alert>}
            <div className="relative mt-3">
              <Field label="Letter" hint="Type /humanize, /shorter, /formal or /generate on its own line and press Enter. You are responsible for the letter's accuracy.">
                {(a) => (
                  <Textarea {...a} ref={textRef} className="min-h-96 font-[Georgia,serif] leading-relaxed" maxLength={6000} value={letter} disabled={busy}
                    placeholder="Click “Write with AI”, or start typing. Type / to see commands."
                    onKeyDown={onKeyDown}
                    onChange={(e) => {
                      setLetter(e.target.value);
                      const hit = slashAtCaret(e.target.value, e.target.selectionStart);
                      setSlash(hit ? hit.query : null);
                    }}
                    onBlur={() => setTimeout(() => setSlash(null), 150)} />
                )}
              </Field>
              {slashMatches.length > 0 && (
                <ul role="listbox" aria-label="Commands" className="absolute left-2 top-16 z-10 w-80 border border-border-strong bg-surface text-sm shadow">
                  {slashMatches.map((c) => (
                    <li key={c.cmd} role="option" aria-selected={false}>
                      <button type="button" className="w-full px-3 py-2 text-left hover:bg-primary-soft"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          const el = textRef.current;
                          const hit = el ? slashAtCaret(el.value, el.selectionStart) : null;
                          const cleaned = el && hit ? [el.value.slice(0, hit.start).replace(/\n$/, ""), el.value.slice(el.selectionStart).replace(/^\n/, "")].filter(Boolean).join("\n") : letter;
                          setLetter(cleaned);
                          run(c.cmd, cleaned);
                        }}>
                        <span className="font-mono font-semibold">/{c.cmd}</span><span className="block text-xs text-text-muted">{c.help}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {busy && <p className="mt-2 text-sm text-text-muted" role="status">AI is {generate.isPending ? "writing your cover letter" : "rewriting your cover letter"}…</p>}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-text-muted">
              <span>{words} words</span>
              {draft && <span>Version {draft.version_number}{draft.generated_by ? " · AI" : " · edited by you"}</span>}
              <Button variant="ghost" size="sm" disabled={letter.trim().length < 50 || busy} loading={saveDraft.isPending} onClick={() => saveDraft.mutate()}>Save draft</Button>
            </div>
            {lastChanges.length > 0 && draft?.content === letter && (
              <Alert tone="success" className="mt-3" title="What the AI changed"><ul className="list-disc pl-5">{lastChanges.map((c) => <li key={c}>{c}</li>)}</ul></Alert>
            )}
            {claims && claims.length > 0 && (
              <Alert tone="warning" title="Check these statements" className="mt-3">
                <ul className="list-disc pl-5">{claims.map((c) => <li key={c.type + c.text}><strong>{c.text}</strong>: {c.reason}</li>)}</ul>
              </Alert>
            )}
          </Panel>
          <Panel number={2} title="Resume">
            {p.resumes.length === 0 ? <p className="text-sm text-text-muted">No processed resume. You can still apply with your profile, or <Link className="text-primary underline" href="/candidate/analysis">upload one</Link>.</p> : (
              <Field label="Attach resume">{(a) => <Select {...a} value={resumeId} onChange={(e) => setResumeId(e.target.value)}><option value="">Don’t attach a resume</option>{p.resumes.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</Select>}</Field>
            )}
          </Panel>
        </div>
        <div className="space-y-6">
          <Panel title="Job Match">
            <Meter value={p.match.relevance_score} label={`${p.match.relevance_score}/100`} />
            <p className="mt-2 text-sm">{ex.summary}</p>
            {ex.matched_required.length > 0 && <p className="mt-2 text-xs"><span className="font-semibold text-success">Matched:</span> {[...ex.matched_required, ...ex.matched_preferred].join(", ")}</p>}
            {ex.missing_required.length + ex.missing_preferred.length > 0 && (
              <p className="mt-1 text-xs"><span className="font-semibold text-danger">Missing:</span> {[...ex.missing_required, ...ex.missing_preferred].join(", ")}</p>
            )}
          </Panel>
          <Panel title="What the Employer Will See">
            <ul className="space-y-1 text-sm">
              <li><span className="text-text-muted">Name:</span> {String(p.facts.name)}</li>
              <li><span className="text-text-muted">Headline:</span> {String(p.facts.headline ?? "—")}</li>
              <li><span className="text-text-muted">Experience:</span> {p.facts.years_experience != null ? `${p.facts.years_experience} years` : "—"}</li>
              <li><span className="text-text-muted">Skills:</span> {p.facts.skills.join(", ") || "—"}</li>
              <li><span className="text-text-muted">Your email</span> (for contact)</li>
            </ul>
            <div className="mt-3"><Badge tone="info">Relevance {p.match.relevance_score}/100</Badge></div>
            <p className="mt-2 text-xs text-text-muted">The employer also sees this relevance summary as an advisory signal.</p>
            <label className="mt-4 flex gap-2 text-sm"><input type="checkbox" checked={approved} onChange={(e) => setApproved(e.target.checked)} className="mt-1" />I reviewed this application and confirm it is accurate.</label>
            <Button className="mt-4 w-full" disabled={!approved || busy} onClick={() => setConfirmOpen(true)}>Submit application</Button>
          </Panel>
        </div>
      </div>
      <ConfirmDialog open={confirmOpen} title="Submit this application?" confirmLabel="Submit" loading={submit.isPending}
        description={`Your profile${resumeId ? ", selected resume" : ""}${letter.trim() ? " and cover letter" : ""} will be shared with ${p.job.company.name}.`}
        onClose={() => setConfirmOpen(false)} onConfirm={() => submit.mutate()}>
        {claims && claims.length > 0 && <p className="flex items-center gap-2 text-sm text-warning"><AlertTriangle className="h-4 w-4" aria-hidden />{claims.length} statement(s) could not be verified against your profile.</p>}
      </ConfirmDialog>
    </>
  );
}

export default function ApplyPage() {
  return (
    <Suspense fallback={<LoadingBlock />}>
      <ApplyInner />
    </Suspense>
  );
}
