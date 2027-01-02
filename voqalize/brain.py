import asyncio
import os
from typing import Any

from google import genai
from pydantic import BaseModel
from voqalize.sdk import Action, Session, serve
from voqalize.sdk.gemini import GeminiBrain


class SubjectQuery(BaseModel):
    subject_name: str


class PageQuery(BaseModel):
    page_name: str


class Navigate(Action):
    tab: str


class AttendWiseBrain(GeminiBrain):
    """Self-hosted Voqalize voice brain for AttendWise.

    Reads the student's attendance snapshot from `session.init` (sent by
    AttendWise's authenticated `/api/voice/start` route) so every tool responds
    in-memory in under 20 ms without extra network calls.
    """

    def __init__(self) -> None:
        super().__init__(
            client=genai.Client(),
            model=os.environ.get("GEMINI_VOICE_MODEL", "gemini-helium"),
            system_instruction=(
                "You are the AttendWise voice assistant helping a college student "
                "track attendance, check today's classes, and avoid dropping below "
                "their required percentage (usually 75%). "
                "Speak concisely in plain, natural sentences suited for voice. "
                "Do not open with filler phrases like 'Sure!' or 'Great question.' "
                "Always call a tool when asked about specific attendance numbers, "
                "safe skips, or today's schedule, and base your answer strictly on "
                "the returned data. Remind the student never to skip 1-credit courses "
                "or lab sessions lightly."
            ),
        )

    async def greet(self, session: Session) -> str:
        init = session.init if isinstance(session.init, dict) else {}
        name = str(init.get("student_name") or "").strip()
        if name and name.lower() != "student":
            return (
                f"Hi {name}, I'm your AttendWise voice assistant. "
                "Ask about your attendance, today's classes, or safe skips."
            )
        return (
            "Hi, I'm your AttendWise voice assistant. "
            "Ask about your attendance, today's classes, or safe skips."
        )

    @property
    def tools(self):
        return [
            self.get_attendance_summary,
            self.get_today_classes,
            self.check_subject_status,
            self.open_page,
        ]

    def _init_data(self) -> dict[str, Any]:
        init = getattr(self.session, "init", None)
        return init if isinstance(init, dict) else {}

    async def get_attendance_summary(self) -> dict[str, Any]:
        """Return overall attendance percentage, counts, and courses below target."""
        data = self._init_data()
        subjects = data.get("subjects") or []
        below = [
            s for s in subjects
            if s.get("percentage") is not None and s["percentage"] < s.get("required", 75)
        ]
        return {
            "overall_percentage": data.get("overall_percentage"),
            "total_attended": data.get("total_attended", 0),
            "total_conducted": data.get("total_conducted", 0),
            "total_missed": data.get("total_missed", 0),
            "subject_count": len(subjects),
            "below_required": [
                {
                    "name": s.get("name"),
                    "percentage": s.get("percentage"),
                    "required": s.get("required"),
                    "classes_needed_to_recover": s.get("classes_needed_to_recover"),
                }
                for s in below
            ],
        }

    async def get_today_classes(self) -> dict[str, Any]:
        """Return today's scheduled college classes, times, rooms, and statuses."""
        data = self._init_data()
        return {
            "today_date": data.get("today_date"),
            "classes": data.get("today_classes") or [],
        }

    async def check_subject_status(self, args: SubjectQuery) -> dict[str, Any]:
        """Look up attendance percentage, safe skips, and recovery count for one subject."""
        data = self._init_data()
        query = args.subject_name.strip().lower()
        subjects = data.get("subjects") or []
        match = next(
            (
                s for s in subjects
                if query in str(s.get("name") or "").lower()
                or query == str(s.get("code") or "").lower()
            ),
            None,
        )
        if not match:
            return {
                "found": False,
                "available_subjects": [s.get("name") for s in subjects],
            }
        return {"found": True, **match}

    async def open_page(self, args: PageQuery) -> dict[str, Any]:
        """Navigate the AttendWise screen to dashboard, calendar, attendance, absence, productivity, analytics, or settings."""
        tab = args.page_name.strip().lower()
        allowed = {
            "dashboard",
            "calendar",
            "attendance",
            "absence",
            "productivity",
            "analytics",
            "settings",
        }
        if tab not in allowed:
            return {"ok": False, "allowed_pages": sorted(allowed)}
        self.session.dispatch(Navigate(tab=tab))
        return {"ok": True, "opened": tab}


async def main() -> None:
    await serve(
        AttendWiseBrain,
        version="0.1.0",
        cortex_url=os.environ["VOQALIZE_CORTEX_URL"],
        api_key=os.environ["VOQALIZE_AGENT_SECRET"],
    )


if __name__ == "__main__":
    asyncio.run(main())
