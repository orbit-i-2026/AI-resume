"""Career agent: resume keywords -> keyword job search -> missing-keyword prompts -> live dashboard data.

Flow (candidate-facing):
  1. Keywords come from the candidate's latest processed resume (skills the extractor found plus every
     taxonomy skill mentioned in the resume text) and from skills confirmed on the profile.
  2. Published jobs are ranked by weighted keyword coverage (required > preferred > mentioned in the
     description), blended with the explainable relevance score from `matching.evaluate`.
  3. Keywords that the best-matching jobs ask for but the resume lacks are surfaced as "missing keywords".
     The candidate decides whether each one is true for them; only then is it added to the profile.
  4. An updated resume (DOCX) can be exported from the confirmed profile, including added keywords.

Nothing here writes to the database except `add_keywords`, so the dashboard can be polled cheaply.
"""

from __future__ import annotations

import io
import re
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from careerpilot.ai.providers import get_embedding_provider
from careerpilot.ai.skills import SkillNormalizer, get_normalizer
from careerpilot.models import (
    Application,
    ApplicationStatusHistory,
    CandidateProfile,
    CandidateSkill,
    CoverLetterDraft,
    Embedding,
    FactStatus,
    Interview,
    Job,
    Notification,
    ProcessingStatus,
    RecommendationEvent,
    Resume,
    SavedJob,
    SkillRequirement,
    User,
)
from careerpilot.services import matching
from careerpilot.services.profiles import get_profile, profile_completeness, years_experience

KEYWORD_WEIGHTS = {"required": 3.0, "preferred": 2.0, "mentioned": 1.0}
ACTIVE_STATUSES = {"submitted", "shortlisted", "interview", "offer"}
PIPELINE = ["submitted", "viewed", "shortlisted", "interview", "offer", "hired"]
STAGE_LABELS = {
    "submitted": "Submitted",
    "viewed": "Viewed by employer",
    "shortlisted": "Shortlisted",
    "interview": "Interview",
    "offer": "Offer",
    "hired": "Hired",
}
_MAX_JOBS_SCANNED = 500


# ----------------------------------------------------------------------------------------- keywords
@dataclass
class Keyword:
    name: str
    key: str
    source: str  # resume | profile | added


def latest_resume(db: Session, user_id: uuid.UUID, resume_id: uuid.UUID | None = None) -> Resume | None:
    stmt = select(Resume).where(Resume.owner_id == user_id)
    if resume_id is not None:
        return db.scalar(stmt.where(Resume.id == resume_id))
    rows = db.scalars(stmt.order_by(Resume.created_at.desc())).all()
    completed = [r for r in rows if r.status == ProcessingStatus.completed]
    primary = [r for r in completed if r.is_primary]
    candidates = primary or completed or list(rows)
    return candidates[0] if candidates else None


def resume_keywords(
    db: Session, user: User, resume: Resume | None, normalizer: SkillNormalizer | None = None
) -> list[Keyword]:
    normalizer = normalizer or get_normalizer(db)
    found: dict[str, Keyword] = {}

    def add(name: str, source: str) -> None:
        display, key, _ = normalizer.normalize(name)
        if key and key not in found:
            found[key] = Keyword(display, key, source)

    if resume is not None and resume.status == ProcessingStatus.completed:
        for fact in resume.facts:
            if fact.fact_type == "skill" and fact.status != FactStatus.rejected:
                add(str(fact.value.get("name", "")), "resume")
        for m in normalizer.find_in_text(resume.extracted_text or ""):
            add(m.canonical, "resume")
    profile = get_profile(db, user.id)
    for skill in profile.skills:
        if skill.status == FactStatus.user_confirmed:
            source = "added" if (skill.evidence or {}).get("source") == "keyword_gap" else "profile"
            if skill.name_normalized in found:
                if source == "added":
                    found[skill.name_normalized].source = "added"
            else:
                found[skill.name_normalized] = Keyword(skill.name, skill.name_normalized, source)
    return sorted(found.values(), key=lambda k: k.name.lower())


def job_keywords(job: Job, normalizer: SkillNormalizer) -> dict[str, tuple[str, str]]:
    """normalized key -> (display name, required|preferred|mentioned)."""
    out: dict[str, tuple[str, str]] = {}
    for s in job.skills:
        req = "required" if s.requirement == SkillRequirement.required else "preferred"
        out[s.name_normalized] = (s.name, req)
    text = f"{job.title}\n{job.description}\n" + "\n".join(job.responsibilities or [])
    for m in normalizer.find_in_text(text):
        display, key, _ = normalizer.normalize(m.canonical)
        out.setdefault(key, (display, "mentioned"))
    return out


# -------------------------------------------------------------------------------------- job search
@dataclass
class KeywordMatch:
    job: Job
    score: int
    keyword_score: int
    relevance: matching.MatchResult
    matched: list[str] = field(default_factory=list)
    missing_required: list[str] = field(default_factory=list)
    missing_preferred: list[str] = field(default_factory=list)
    missing_mentioned: list[str] = field(default_factory=list)


def keyword_job_search(
    db: Session, user: User, keywords: list[Keyword], *, limit: int = 20, normalizer: SkillNormalizer | None = None
) -> list[KeywordMatch]:
    if not keywords:
        return []
    from careerpilot.services.jobs import public_jobs_query

    normalizer = normalizer or get_normalizer(db)
    have = {k.key for k in keywords}
    applied = select(Application.job_id).where(Application.candidate_user_id == user.id)
    dismissed = select(RecommendationEvent.job_id).where(
        RecommendationEvent.user_id == user.id, RecommendationEvent.event_type == "dismiss"
    )
    jobs = (
        db.scalars(
            public_jobs_query()
            .where(Job.id.not_in(applied), Job.id.not_in(dismissed))
            .order_by(Job.published_at.desc())
            .limit(_MAX_JOBS_SCANNED)
        )
        .unique()
        .all()
    )
    if not jobs:
        return []
    view = matching.candidate_view(db, user.id)
    model = get_embedding_provider().model
    vectors = {
        row[0]: row[1]
        for row in db.execute(
            select(Embedding.owner_id, Embedding.vector).where(
                Embedding.owner_type == "job", Embedding.model == model, Embedding.owner_id.in_([j.id for j in jobs])
            )
        )
    }
    results: list[KeywordMatch] = []
    for job in jobs:
        wanted = job_keywords(job, normalizer)
        if not wanted:
            continue
        total = sum(KEYWORD_WEIGHTS[r] for _, r in wanted.values())
        got = sum(KEYWORD_WEIGHTS[r] for k, (_, r) in wanted.items() if k in have)
        if got == 0:
            continue
        keyword_score = round(100 * got / total)
        relevance = matching.evaluate(view, job, job_vector=vectors.get(job.id))
        if relevance.eligibility == "ineligible":
            continue
        # Keyword coverage drives the ranking; the profile-based relevance score refines it.
        blended = round(0.7 * keyword_score + 0.3 * relevance.score) if view.skills else keyword_score
        ordered = sorted(wanted.items(), key=lambda kv: (list(KEYWORD_WEIGHTS).index(kv[1][1]), kv[1][0].lower()))
        results.append(
            KeywordMatch(
                job=job,
                score=blended,
                keyword_score=keyword_score,
                relevance=relevance,
                matched=[d for k, (d, _) in ordered if k in have],
                missing_required=[d for k, (d, r) in ordered if k not in have and r == "required"],
                missing_preferred=[d for k, (d, r) in ordered if k not in have and r == "preferred"],
                missing_mentioned=[d for k, (d, r) in ordered if k not in have and r == "mentioned"],
            )
        )
    results.sort(key=lambda r: (-r.score, -r.keyword_score, str(r.job.id)))
    return results[:limit]


def missing_keywords(matches: list[KeywordMatch], *, top_jobs: int = 10, limit: int = 12) -> list[dict[str, Any]]:
    """Keywords the best-matching jobs ask for that the resume does not contain, most important first."""
    stats: dict[str, dict[str, Any]] = {}
    for m in matches[:top_jobs]:
        for name, kind in (
            [(n, "required") for n in m.missing_required]
            + [(n, "preferred") for n in m.missing_preferred]
            + [(n, "mentioned") for n in m.missing_mentioned]
        ):
            row = stats.setdefault(
                name.lower(), {"name": name, "required_in": 0, "preferred_in": 0, "mentioned_in": 0, "jobs": []}
            )
            row[f"{kind}_in"] += 1
            if len(row["jobs"]) < 3:
                row["jobs"].append({"id": str(m.job.id), "title": m.job.title})
    rows = list(stats.values())
    for r in rows:
        r["job_count"] = r["required_in"] + r["preferred_in"] + r["mentioned_in"]
        r["importance"] = "high" if r["required_in"] else "medium" if r["preferred_in"] else "low"
    rows.sort(key=lambda r: (-r["required_in"], -r["preferred_in"], -r["job_count"], r["name"].lower()))
    return rows[:limit]


def add_keywords(db: Session, user: User, names: list[str]) -> list[str]:
    """Add keywords the candidate confirmed they genuinely have to their profile skills."""
    normalizer = get_normalizer(db)
    profile = get_profile(db, user.id)
    existing = {s.name_normalized: s for s in profile.skills}
    added: list[str] = []
    for raw in names:
        if not raw or not raw.strip():
            continue
        display, key, _ = normalizer.normalize(raw)
        skill = existing.get(key)
        if skill is not None:
            if skill.status != FactStatus.user_confirmed:
                skill.status = FactStatus.user_confirmed
                added.append(display)
            continue
        skill = CandidateSkill(
            name=display,
            name_normalized=key,
            status=FactStatus.user_confirmed,
            evidence={"source": "keyword_gap", "confirmed_at": datetime.now(UTC).isoformat()},
        )
        profile.skills.append(skill)
        existing[key] = skill
        added.append(display)
    db.commit()
    matching.refresh_candidate_embedding(db, user.id)
    return added


# ------------------------------------------------------------------------------------- serialization
def _job_brief(job: Job) -> dict[str, Any]:
    return {
        "id": str(job.id),
        "title": job.title,
        "company": job.company.name if job.company else None,
        "company_verified": bool(
            job.company
            and getattr(job.company.verification_status, "value", job.company.verification_status) == "verified"
        ),
        "location_city": job.location_city,
        "location_country": job.location_country,
        "work_arrangement": getattr(job.work_arrangement, "value", str(job.work_arrangement)),
        "employment_type": getattr(job.employment_type, "value", str(job.employment_type)),
        "salary_min": job.salary_min,
        "salary_max": job.salary_max,
        "salary_currency": job.salary_currency,
        "published_at": job.published_at,
        "external_apply_url": job.external_apply_url,
    }


def match_row(m: KeywordMatch) -> dict[str, Any]:
    return {
        "job": _job_brief(m.job),
        "score": m.score,
        "keyword_score": m.keyword_score,
        "relevance_score": m.relevance.score,
        "eligibility": m.relevance.eligibility,
        "matched_keywords": m.matched,
        "missing_required": m.missing_required,
        "missing_preferred": m.missing_preferred,
        "missing_mentioned": m.missing_mentioned,
        "summary": m.relevance.explanation.get("summary"),
    }


def _resume_brief(resume: Resume | None) -> dict[str, Any] | None:
    if resume is None:
        return None
    pending = sum(1 for f in resume.facts if f.status in (FactStatus.stated, FactStatus.inferred))
    return {
        "id": str(resume.id),
        "label": resume.label,
        "status": resume.status.value,
        "status_detail": resume.status_detail,
        "is_primary": resume.is_primary,
        "model_name": resume.model_name,
        "uploaded_at": resume.created_at,
        "processed_at": resume.processed_at,
        "pending_facts": pending,
    }


def analysis(db: Session, user: User, resume_id: uuid.UUID | None = None, *, limit: int = 20) -> dict[str, Any]:
    normalizer = get_normalizer(db)
    resume = latest_resume(db, user.id, resume_id)
    keywords = resume_keywords(db, user, resume, normalizer)
    matches = keyword_job_search(db, user, keywords, limit=limit, normalizer=normalizer)
    return {
        "resume": _resume_brief(resume),
        "keywords": [{"name": k.name, "source": k.source} for k in keywords],
        "jobs": [match_row(m) for m in matches],
        "missing_keywords": missing_keywords(matches),
        "generated_at": datetime.now(UTC),
    }


# ------------------------------------------------------------------------------------------ tracking
def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def tracking_row(app: Application, job: Job | None, next_interview: Interview | None) -> dict[str, Any]:
    reached: dict[str, datetime | None] = {"submitted": _as_utc(app.submitted_at or app.created_at)}
    if app.first_viewed_at:
        reached["viewed"] = _as_utc(app.first_viewed_at)
    for h in app.history:
        if h.to_status in PIPELINE and h.to_status not in reached:
            reached[h.to_status] = _as_utc(h.created_at)
    # Later stages imply the employer viewed the application.
    if any(s in reached for s in PIPELINE[2:]) and "viewed" not in reached:
        reached["viewed"] = None
    status = app.status.value
    stages = [
        {"key": key, "label": STAGE_LABELS[key], "reached": key in reached, "at": reached.get(key)} for key in PIPELINE
    ]
    times = [t for t in [*reached.values(), *(_as_utc(h.created_at) for h in app.history)] if t is not None]
    last_update = max(times) if times else None
    current = max((i for i, s in enumerate(stages) if s["reached"]), default=0)
    return {
        "id": str(app.id),
        "status": status,
        "closed": status in {"rejected", "withdrawn", "hired"},
        "job": _job_brief(job) if job else None,
        "submitted_at": _as_utc(app.submitted_at),
        "first_viewed_at": _as_utc(app.first_viewed_at),
        "last_update_at": last_update,
        "stages": stages,
        "current_stage": stages[current]["label"],
        "progress_percent": round(100 * (current + 1) / len(PIPELINE)),
        "next_interview": (
            {
                "starts_at": _as_utc(next_interview.starts_at),
                "duration_minutes": next_interview.duration_minutes,
                "location_or_link": next_interview.location_or_link,
            }
            if next_interview
            else None
        ),
    }


def dashboard(db: Session, user: User) -> dict[str, Any]:
    """Everything the job-seeker dashboard shows, in one read-only call (polled for live updates)."""
    now = datetime.now(UTC)
    normalizer = get_normalizer(db)
    profile: CandidateProfile = get_profile(db, user.id)
    resume = latest_resume(db, user.id)
    keywords = resume_keywords(db, user, resume, normalizer)
    matches = keyword_job_search(db, user, keywords, limit=8, normalizer=normalizer)

    apps = db.scalars(
        select(Application).where(Application.candidate_user_id == user.id).order_by(Application.created_at.desc())
    ).all()
    app_ids = [a.id for a in apps]
    jobs = {j.id: j for j in db.scalars(select(Job).where(Job.id.in_([a.job_id for a in apps]))).unique()}
    interviews = (
        db.scalars(
            select(Interview)
            .where(Interview.application_id.in_(app_ids), Interview.status == "scheduled")
            .order_by(Interview.starts_at)
        ).all()
        if app_ids
        else []
    )
    upcoming = [i for i in interviews if (_as_utc(i.starts_at) or now) >= now]
    next_by_app: dict[uuid.UUID, Interview] = {}
    for i in upcoming:
        next_by_app.setdefault(i.application_id, i)
    tracking = [tracking_row(a, jobs.get(a.job_id), next_by_app.get(a.id)) for a in apps]

    counts: dict[str, int] = defaultdict(int)
    for a in apps:
        counts[a.status.value] += 1
    viewed = sum(1 for a in apps if a.first_viewed_at)
    responded = sum(1 for a in apps if a.status.value in {"shortlisted", "interview", "offer", "hired", "rejected"})

    # Activity feed: application status changes, resume processing and cover-letter drafts.
    activity: list[dict[str, Any]] = []
    if app_ids:
        history = db.execute(
            select(ApplicationStatusHistory, Application.job_id)
            .join(Application, Application.id == ApplicationStatusHistory.application_id)
            .where(Application.candidate_user_id == user.id)
            .order_by(ApplicationStatusHistory.created_at.desc())
            .limit(20)
        ).all()
        for h, job_id in history:
            job = jobs.get(job_id)
            title = f"{job.title} at {job.company.name}" if job and job.company else "an application"
            text = {
                "submitted": f"You applied to {title}",
                "withdrawn": f"You withdrew your application to {title}",
            }.get(h.to_status, f"{title}: status changed to {h.to_status.replace('_', ' ')}")
            activity.append(
                {
                    "at": _as_utc(h.created_at),
                    "kind": "application",
                    "text": text,
                    "link": f"/candidate/applications/{h.application_id}",
                }
            )
    for r in db.scalars(select(Resume).where(Resume.owner_id == user.id).order_by(Resume.created_at.desc()).limit(5)):
        activity.append(
            {
                "at": _as_utc(r.created_at),
                "kind": "resume",
                "text": f"Uploaded resume “{r.label}”",
                "link": f"/candidate/resumes/{r.id}",
            }
        )
        if r.processed_at:
            activity.append(
                {
                    "at": _as_utc(r.processed_at),
                    "kind": "resume",
                    "text": f"AI analysed resume “{r.label}”",
                    "link": f"/candidate/resumes/{r.id}",
                }
            )
    drafts = db.scalars(
        select(CoverLetterDraft)
        .where(CoverLetterDraft.owner_id == user.id)
        .order_by(CoverLetterDraft.created_at.desc())
        .limit(40)
    ).all()
    draft_jobs = {j.id: j for j in db.scalars(select(Job).where(Job.id.in_({d.job_id for d in drafts}))).unique()}
    for d in drafts[:5]:
        job = draft_jobs.get(d.job_id)
        how = "AI" if d.generated_by else "you"
        activity.append(
            {
                "at": _as_utc(d.created_at),
                "kind": "cover_letter",
                "text": f"Cover letter v{d.version_number} for {job.title if job else 'a job'} saved by {how}",
                "link": f"/candidate/apply/{d.job_id}",
            }
        )
    activity.sort(key=lambda a: a["at"] or now, reverse=True)

    applied_jobs = {a.job_id for a in apps}
    letters: list[dict[str, Any]] = []
    seen: set[uuid.UUID] = set()
    for d in drafts:
        if d.job_id in seen:
            continue
        seen.add(d.job_id)
        job = draft_jobs.get(d.job_id)
        letters.append(
            {
                "job_id": str(d.job_id),
                "job_title": job.title if job else "Job",
                "company": job.company.name if job and job.company else None,
                "version": d.version_number,
                "generated_by": d.generated_by,
                "unsupported_claims": len(d.unsupported_claims or []),
                "updated_at": _as_utc(d.created_at),
                "submitted": d.job_id in applied_jobs,
                "words": len(re.findall(r"\w+", d.content)),
            }
        )
    saved = (
        db.scalars(
            select(Job)
            .join(SavedJob, SavedJob.job_id == Job.id)
            .where(SavedJob.user_id == user.id)
            .order_by(SavedJob.created_at.desc())
            .limit(5)
        )
        .unique()
        .all()
    )
    unread = db.scalar(
        select(func.count())
        .select_from(Notification)
        .where(Notification.user_id == user.id, Notification.read_at.is_(None))
    )
    notes = db.scalars(
        select(Notification).where(Notification.user_id == user.id).order_by(Notification.created_at.desc()).limit(6)
    ).all()

    completeness = profile_completeness(profile)
    confirmed = [s for s in profile.skills if s.status == FactStatus.user_confirmed]
    return {
        "generated_at": now,
        "candidate": {
            "name": user.full_name,
            "email": user.email,
            "headline": profile.headline,
            "location": ", ".join(p for p in [profile.location_city, profile.location_country] if p) or None,
            "years_experience": years_experience(profile),
            "skills_confirmed": len(confirmed),
            "completeness": completeness,
        },
        "kpis": {
            "applications_total": len(apps),
            "applications_active": sum(counts[s] for s in ACTIVE_STATUSES),
            "viewed_by_employer": viewed,
            "response_rate": round(100 * responded / len(apps)) if apps else 0,
            "interviews": counts["interview"],
            "upcoming_interviews": len(upcoming),
            "offers": counts["offer"] + counts["hired"],
            "recommended_jobs": len(matches),
            "keywords": len(keywords),
            "unread_notifications": unread or 0,
        },
        "pipeline": [
            {"status": s, "count": counts[s]}
            for s in ["submitted", "shortlisted", "interview", "offer", "hired", "rejected", "withdrawn"]
        ],
        "resume": _resume_brief(resume),
        "keywords": [{"name": k.name, "source": k.source} for k in keywords],
        "missing_keywords": missing_keywords(matches, limit=8),
        "recommended": [match_row(m) for m in matches],
        "applications": tracking,
        "interviews": [
            {
                "application_id": str(i.application_id),
                "job_title": next(
                    (jobs[a.job_id].title for a in apps if a.id == i.application_id and a.job_id in jobs), None
                ),
                "company": next(
                    (jobs[a.job_id].company.name for a in apps if a.id == i.application_id and a.job_id in jobs), None
                ),
                "starts_at": _as_utc(i.starts_at),
                "duration_minutes": i.duration_minutes,
                "location_or_link": i.location_or_link,
            }
            for i in upcoming[:5]
        ],
        "cover_letters": letters[:8],
        "saved_jobs": [_job_brief(j) for j in saved],
        "activity": activity[:15],
        "notifications": [
            {
                "id": str(n.id),
                "title": n.title,
                "body": n.body,
                "link": n.link,
                "read": n.read_at is not None,
                "at": _as_utc(n.created_at),
            }
            for n in notes
        ],
    }


# ------------------------------------------------------------------------------------ resume export
def resume_docx(db: Session, user: User) -> bytes:
    """Build an updated resume (DOCX) from the candidate's confirmed profile, including added keywords."""
    from docx import Document as DocxDocument
    from docx.shared import Pt

    profile = get_profile(db, user.id)
    doc = DocxDocument()
    style = doc.styles["Normal"]
    style.font.name = "Calibri"
    style.font.size = Pt(10.5)
    doc.add_heading(user.full_name, level=0)
    contact = " | ".join(
        p
        for p in [
            ", ".join(x for x in [profile.location_city, profile.location_country] if x),
            user.email,
            profile.phone,
            *(profile.links or []),
        ]
        if p
    )
    if profile.headline:
        doc.add_paragraph(profile.headline).runs[0].bold = True
    if contact:
        doc.add_paragraph(contact)
    if profile.summary:
        doc.add_heading("Professional Summary", level=1)
        doc.add_paragraph(profile.summary)
    skills = sorted({s.name for s in profile.skills if s.status == FactStatus.user_confirmed}, key=str.lower)
    if skills:
        doc.add_heading("Skills", level=1)
        doc.add_paragraph(", ".join(skills))
    exps = [e for e in profile.experiences if e.status == FactStatus.user_confirmed]
    if exps:
        doc.add_heading("Professional Experience", level=1)
        for e in sorted(exps, key=lambda x: (x.is_current, x.start_date or datetime.min.date()), reverse=True):
            p = doc.add_paragraph()
            p.add_run(f"{e.title}, {e.company}").bold = True
            start = e.start_date.strftime("%b %Y") if e.start_date else ""
            end = "Present" if e.is_current else (e.end_date.strftime("%b %Y") if e.end_date else "")
            if start or end:
                p.add_run(f"    {start} – {end}".rstrip(" –"))
            for line in (e.description or "").splitlines():
                line = line.strip().lstrip("•*-").strip()
                if line:
                    doc.add_paragraph(line, style="List Bullet")
    edus = [e for e in profile.educations if e.status == FactStatus.user_confirmed]
    if edus:
        doc.add_heading("Education", level=1)
        for edu in edus:
            text = ", ".join(x for x in [edu.degree, edu.field_of_study] if x)
            p = doc.add_paragraph()
            p.add_run(edu.institution).bold = True
            if text:
                p.add_run(f" — {text}")
            if edu.end_date:
                p.add_run(f" ({edu.end_date.year})")
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()
