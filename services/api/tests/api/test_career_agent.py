"""Career agent flow: resume keywords -> keyword job search -> missing keywords -> cover letter commands ->
live dashboard tracking (mock AI provider, inline tasks)."""

from __future__ import annotations

import io
import uuid

from tests.conftest import ApiClient, make_pdf, register_verified, setup_company_and_job


def _upload(candidate: ApiClient) -> dict:  # type: ignore[type-arg]
    r = candidate.post(
        "/api/v1/candidate/resumes", files={"file": ("ada-cv.pdf", make_pdf(), "application/octet-stream")}
    )
    assert r.status_code == 201, r.text
    return r.json()


def test_resume_keywords_find_jobs_and_missing_keywords(candidate, employer, admin) -> None:  # type: ignore[no-untyped-def]
    _, job_id = setup_company_and_job(employer, admin)
    resume = _upload(candidate)

    # Keywords come straight from the resume, before the candidate confirms anything.
    r = candidate.get("/api/v1/candidate/career-agent/analysis")
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["resume"]["id"] == resume["id"] and data["resume"]["pending_facts"] > 0
    names = {k["name"] for k in data["keywords"]}
    assert {"Python", "PostgreSQL", "FastAPI", "Kubernetes"} <= names
    assert data["jobs"] and data["jobs"][0]["job"]["id"] == job_id
    top = data["jobs"][0]
    assert {"Python", "PostgreSQL", "FastAPI"} <= set(top["matched_keywords"])
    assert top["missing_preferred"] == ["Terraform"] and top["missing_required"] == []
    missing = {m["name"]: m for m in data["missing_keywords"]}
    assert "Terraform" in missing and missing["Terraform"]["importance"] == "medium"
    assert missing["Terraform"]["jobs"][0]["id"] == job_id

    # Candidate confirms they have Terraform -> it is added and no longer missing.
    r = candidate.post("/api/v1/candidate/career-agent/keywords", json={"keywords": ["terraform"]})
    assert r.status_code == 200 and r.json()["added"] == ["Terraform"]
    data = candidate.get("/api/v1/candidate/career-agent/analysis").json()
    assert "Terraform" not in {m["name"] for m in data["missing_keywords"]}
    assert any(k["name"] == "Terraform" and k["source"] == "added" for k in data["keywords"])
    assert data["jobs"][0]["keyword_score"] == 100

    # Updated resume export includes the added keyword.
    r = candidate.get("/api/v1/candidate/career-agent/resume.docx")
    assert r.status_code == 200 and r.content[:2] == b"PK"
    from docx import Document

    text = "\n".join(p.text for p in Document(io.BytesIO(r.content)).paragraphs)
    assert "Ada Candidate" in text and "Terraform" in text


def test_analysis_rejects_other_users_resume(app, candidate) -> None:  # type: ignore[no-untyped-def]
    resume = _upload(candidate)
    other = register_verified(app, "candidate", name="Other Person")
    r = other.get(f"/api/v1/candidate/career-agent/analysis?resume_id={resume['id']}")
    assert r.status_code == 404


def test_cover_letter_header_and_slash_commands(candidate, employer, admin) -> None:  # type: ignore[no-untyped-def]
    _, job_id = setup_company_and_job(employer, admin)
    resume = _upload(candidate)
    detail = candidate.get(f"/api/v1/candidate/resumes/{resume['id']}").json()
    accept = [f["id"] for f in detail["facts"] if f["fact_type"] in ("skill", "experience", "education")]
    assert (
        candidate.post(f"/api/v1/candidate/resumes/{resume['id']}/review", json={"accept": accept}).status_code == 200
    )
    candidate.put("/api/v1/candidate/profile", json={"phone": "+1 555 010 0000", "location_country": "US"})

    r = candidate.post(f"/api/v1/candidate/jobs/{job_id}/cover-letters/generate", json={"tone": "professional"})
    assert r.status_code == 201, r.text
    letter = r.json()
    content = letter["content"]
    # Contact header from the profile, then a greeting addressed to the company.
    assert content.startswith("Ada Candidate\n")
    assert candidate.user["email"] in content and "+1 555 010 0000" in content
    assert "Re: Application for Senior Python Backend Engineer" in content
    assert "Dear Acme Corp Hiring Team," in content
    assert letter["unsupported_claims"] == [], letter["unsupported_claims"]

    r = candidate.post(
        f"/api/v1/candidate/jobs/{job_id}/cover-letters/rewrite", json={"content": content, "mode": "humanize"}
    )
    assert r.status_code == 201, r.text
    human = r.json()
    assert human["version_number"] == letter["version_number"] + 1 and human["changes"]
    assert "I am writing to apply" not in human["content"] and "I'd" in human["content"]
    assert human["content"].startswith("Ada Candidate\n")  # header kept, never sent to the model
    assert "Best regards," in human["content"]

    r = candidate.post(
        f"/api/v1/candidate/jobs/{job_id}/cover-letters/rewrite", json={"content": human["content"], "mode": "formal"}
    )
    assert r.status_code == 201 and "I'd" not in r.json()["content"]
    r = candidate.post(
        f"/api/v1/candidate/jobs/{job_id}/cover-letters/rewrite", json={"content": content, "mode": "shorten"}
    )
    assert r.status_code == 201 and len(r.json()["content"]) < len(content)
    bad = candidate.post(
        f"/api/v1/candidate/jobs/{job_id}/cover-letters/rewrite", json={"content": content, "mode": "x"}
    )
    assert bad.status_code == 422


def test_dashboard_tracks_applications_live(candidate, employer, admin) -> None:  # type: ignore[no-untyped-def]
    empty = candidate.get("/api/v1/candidate/dashboard")
    assert empty.status_code == 200, empty.text
    assert empty.json()["kpis"]["applications_total"] == 0 and empty.json()["resume"] is None

    _, job_id = setup_company_and_job(employer, admin)
    resume = _upload(candidate)
    dash = candidate.get("/api/v1/candidate/dashboard").json()
    assert dash["recommended"][0]["job"]["id"] == job_id
    assert any(a["kind"] == "resume" for a in dash["activity"])

    body = {"job_id": job_id, "resume_id": resume["id"], "confirm": True}
    r = candidate.post("/api/v1/candidate/applications", json=body, headers={"Idempotency-Key": f"k-{uuid.uuid4()}"})
    assert r.status_code == 201, r.text
    app_id = r.json()["id"]

    dash = candidate.get("/api/v1/candidate/dashboard").json()
    row = dash["applications"][0]
    assert row["id"] == app_id and row["status"] == "submitted" and row["current_stage"] == "Submitted"
    assert [s["reached"] for s in row["stages"]] == [True, False, False, False, False, False]
    assert dash["kpis"]["applications_total"] == 1 and dash["kpis"]["applications_active"] == 1
    assert dash["recommended"] == []  # applied jobs leave the recommendation list

    # Employer opens the application and shortlists it -> the next poll shows the new stage.
    employer.get(f"/api/v1/employer/applications/{app_id}")
    employer.post(f"/api/v1/employer/applications/{app_id}/status", json={"status": "shortlisted"})
    dash = candidate.get("/api/v1/candidate/dashboard").json()
    row = dash["applications"][0]
    assert row["status"] == "shortlisted" and row["current_stage"] == "Shortlisted"
    assert [s["reached"] for s in row["stages"]][:3] == [True, True, True]
    assert dash["kpis"]["viewed_by_employer"] == 1 and dash["kpis"]["response_rate"] == 100
    assert any("shortlisted" in a["text"] for a in dash["activity"])
    assert {p["status"]: p["count"] for p in dash["pipeline"]}["shortlisted"] == 1
