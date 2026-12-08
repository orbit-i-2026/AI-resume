"""Seed demo data: a verified employer company with published jobs, a job seeker and an admin.

Run by scripts/run.py --demo (from services/api, with the API's environment). Safe to run more than once:
it does nothing when the demo job seeker already exists. Local development only.
"""

# ruff: noqa: E501 - demo data table
from __future__ import annotations

import re

from fastapi.testclient import TestClient
from sqlalchemy import select

from careerpilot.cli import create_admin
from careerpilot.config import get_settings
from careerpilot.db import session_factory
from careerpilot.infra import email as email_mod
from careerpilot.main import create_app
from careerpilot.models import User

PASSWORD = "correct horse battery staple"  # noqa: S105 - local demo accounts only
SEEKER = "ada@example.org"
EMPLOYER = "hr@acme-corp.example"
ADMIN = "admin@example.org"

JOBS = [
    ("Senior Python Backend Engineer", "Build Python APIs with FastAPI and PostgreSQL on AWS. You will own services end to end.",
     ["Python", "PostgreSQL", "FastAPI"], ["Kubernetes", "Terraform"], "remote", 120000, 160000),
    ("Platform Engineer", "Run our Kubernetes platform on AWS with Terraform and Docker. Python scripting is a plus.",
     ["Kubernetes", "Terraform", "AWS"], ["Python", "Go"], "hybrid", 110000, 150000),
    ("Django Developer", "Maintain Django applications and REST APIs backed by PostgreSQL and Redis.",
     ["Django", "PostgreSQL"], ["Redis", "React"], "remote", 90000, 120000),
    ("Data Engineer", "Design data pipelines with Python, Apache Spark and Airflow on AWS.",
     ["Python", "Apache Spark", "Airflow"], ["Snowflake"], "onsite", 100000, 140000),
    ("Frontend Engineer", "Build accessible React and TypeScript user interfaces for our hiring products.",
     ["React", "TypeScript"], ["Next.js"], "remote", 95000, 130000),
]  # fmt: skip


class Client:
    def __init__(self, app: object) -> None:
        self.c = TestClient(app, base_url="http://testserver")  # type: ignore[arg-type]

    def post(self, url: str, **kw: object) -> dict | None:
        token = self.c.cookies.get(get_settings().csrf_cookie_name)
        r = self.c.post(url, headers={"X-CSRF-Token": token} if token else {}, **kw)  # type: ignore[arg-type]
        if r.status_code >= 300:
            raise SystemExit(f"Demo seed failed at {url}: {r.status_code} {r.text}")
        return r.json() if r.content else None


def already_seeded() -> bool:
    with session_factory()() as db:
        return db.scalar(select(User).where(User.email == SEEKER)) is not None


def verify_token(to: str) -> str:
    for m in reversed(email_mod.get_email_provider().outbox):  # type: ignore[attr-defined]
        if m.to == to and (x := re.search(r"/verify-email\?token=([A-Za-z0-9_\-]+)", m.text)):
            return x.group(1)
    raise SystemExit(f"Demo seed failed: no verification email for {to}")


def main() -> None:
    if already_seeded():
        print("Demo data already present.")
        return
    # Capture verification emails in memory so the demo never sends real email.
    email_mod.set_email_provider(email_mod.ConsoleEmailProvider())
    app = create_app()

    def user(email: str, name: str, role: str) -> Client:
        c = Client(app)
        c.post("/api/v1/auth/register", json={"email": email, "password": PASSWORD, "full_name": name, "role": role,
                                              "ai_processing_consent": True})  # fmt: skip
        if get_settings().require_email_verification:
            c.post("/api/v1/auth/verify-email", json={"token": verify_token(email)})
        c.post("/api/v1/auth/login", json={"email": email, "password": PASSWORD})
        return c

    emp = user(EMPLOYER, "Erin Employer", "employer")
    user(SEEKER, "Ada Candidate", "candidate")
    create_admin(ADMIN, "Admin Person", PASSWORD)
    adm = Client(app)
    adm.post("/api/v1/auth/login", json={"email": ADMIN, "password": PASSWORD})

    company = emp.post("/api/v1/employer/companies", json={"name": "Acme Corp", "email_domain": "acme-corp.example",
                                                           "website": "https://acme-corp.example"})  # fmt: skip
    assert company is not None
    emp.post(f"/api/v1/employer/companies/{company['id']}/verification", json={"evidence_note": "HR lead"})
    adm.post(f"/api/v1/admin/companies/{company['id']}/verification", json={"approve": True})

    for title, desc, req, pref, arrangement, lo, hi in JOBS:
        job = emp.post(
            f"/api/v1/employer/companies/{company['id']}/jobs",
            json={
                "title": title, "description": desc, "required_skills": [{"name": n} for n in req],
                "preferred_skills": [{"name": n} for n in pref], "min_experience_years": 3,
                "employment_type": "full_time", "work_arrangement": arrangement, "location_city": "Austin",
                "location_country": "US", "salary_min": lo, "salary_max": hi, "salary_currency": "USD",
            },
        )  # fmt: skip
        assert job is not None
        emp.post(f"/api/v1/employer/jobs/{job['id']}/status", json={"status": "published"})
    print(f"Demo data added: {len(JOBS)} published jobs at Acme Corp.")


if __name__ == "__main__":
    main()
