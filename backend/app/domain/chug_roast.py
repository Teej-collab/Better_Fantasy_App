"""
A short AI trash-talk write-up for each graded chug (2026-09-24,
commissioner's request) — the chug board's version of the weekly recap
column (app/domain/narrative_engine.py), through the same Anthropic
wrapper (app/providers/anthropic_narrative.py) and the same rule: the
model only phrases facts it's handed, it never invents any.

Generated right after a chug is recorded (app/routers/chug.py's
upload). Strictly best-effort: no API key, an API error, or a slow
response (ROAST_TIMEOUT_SECONDS) just means that chug has no write-up —
the grade and debt payoff never depend on it.
"""
import asyncio
import logging

from app import ai_usage, config
from app.domain import pronouns
from app.domain.chug_record import COUNTS_AS_RECORD, league_record
from app.providers.anthropic_narrative import generate_narrative

logger = logging.getLogger(__name__)

ROAST_TIMEOUT_SECONDS = 25

# The analyzer's chug boundaries land within about a second of the real
# ones, either way (hand-checked 2026-11-30: -0.8s to +1.0s). Two times
# closer than this can't be told apart, so a chug only counts as beating
# a time by more than this — Niko's report: the write-ups kept crowning
# new league records that weren't. A chug that beats the league record
# outright waits for the commissioner instead (app/domain/chug_record.py).
RECORD_MARGIN_SECONDS = 1.0
# Room for the model's own thinking on top of a 2-3 sentence answer —
# generate_narrative logs if this is ever hit.
ROAST_MAX_TOKENS = 1000

ROAST_PROMPT = """You are the trash-talking voice of a fantasy football league's chug board. In this \
league, every starter who scores zero or fewer fantasy points costs their owner one beer chug, filmed and \
graded by the app. Unpaid chugs double every Monday night; three missed weeks in a row turn them into a \
$10-per-chug fine. You're given the facts of one chug that was just graded. Write a short reaction to it.

Use ONLY the facts you're handed — never invent a stat, a name, a detail about the video, or anything \
else not in the data. The grading: final grade out of 10 = 50% time score + 30% smoothness + 20% hype \
(graded on the video's content: owning the bust that put them here, being funny, committing to a bit). \
Time score is 10 for 2 seconds or less, 9 for 3, 8 for 4, 7 for 5, \
dropping a point per extra second after that, down to 0.

Records: the camera times a chug to within about a second, so never say this chug set or broke a record, \
beat anyone's time, or was their personal best unless a fact line says so in those words. When the facts \
say it's too close to call, it's too close to call — don't pick a winner.

Tone: your most ruthless group-chat friend — cocky, quick, genuinely funny. Roast a slow or sloppy chug, \
grudgingly respect a fast one, and needle anyone still owing chugs or fines. Keep it about the chug, the \
debt and their fantasy season — never about anyone's body, looks, health, drinking habits outside this \
game, or anything personal. Don't assume anyone's gender — use names, or "they". Two or three \
sentences, plain text only: no title, no hashtags, no markdown, at most one emoji."""


async def gather_facts(
    conn, *, chug_id: int, owner_id: int, owner_name: str, season: int, league_id: int,
    result: dict, owed_before: int, owed_after: int, fined_owed: int, posted_by_commissioner: bool,
    hype_detail: dict | None = None, record_pending: bool = False,
) -> str:
    history = await conn.fetchrow(
        f"""
        SELECT count(*) AS lifetime, min(cs.chug_time_seconds) FILTER (WHERE {COUNTS_AS_RECORD}) AS best_time,
               max(cs.final_score) AS best_grade
        FROM chug_scores cs
        WHERE cs.owner_id = $1 AND cs.league_id = $2 AND cs.id <> $3
        """,
        owner_id, league_id, chug_id,
    )
    record = await league_record(conn, league_id, exclude_chug_id=chug_id)
    fastest = await league_record(conn, league_id, season=season, exclude_chug_id=chug_id)
    seconds = float(result["duration_seconds"])

    lines = [
        f"Chugger: {owner_name}",
        f"Chug time: {result['duration_seconds']:.2f} seconds",
        f"Final grade: {result['final']}/10 (time {result['time_score']}/10, "
        f"smoothness {result['smoothness_score']}/10, hype {result['hype_score']}/10)",
    ]
    if hype_detail:
        if hype_detail.get("verdict"):
            lines.append(f"Hype judge's take on the video: {hype_detail['verdict']}")
        if hype_detail.get("quote"):
            lines.append(f"Best line they said in the video: \"{hype_detail['quote']}\"")
    if owed_before > 0:
        lines.append(f"This chug paid off one owed chug: owed {owed_before} before, {owed_after} still owed")
    else:
        lines.append("Owed nothing — this was a bonus chug, done for fun")
    if fined_owed > 0:
        lines.append(f"Still owes ${fined_owed * 10} in unpaid chug fines ({fined_owed} fined chugs)")
    if history["lifetime"]:
        line = f"Their previous chugs in this league: {history['lifetime']}; previous best grade {history['best_grade']}/10"
        if history["best_time"] is not None:
            best = float(history["best_time"])
            line += f"; previous fastest {best:.2f}s — {_versus(seconds, best, 'their personal best')}"
        lines.append(line)
    else:
        lines.append("This is their first chug on record in this league")
    if record:
        verdict = (
            "faster on the camera's clock, but the commissioner has to watch the video and confirm it first, "
            "so it is NOT a record yet — it's under review"
            if record_pending else _versus(seconds, record["seconds"], "the league record")
        )
        lines.append(
            f"League record, all seasons (before this one): {record['display_name']}, {record['seconds']:.2f}s — {verdict}"
        )
    if fastest and (not record or fastest["id"] != record["id"]):
        lines.append(
            f"League's fastest chug this season (before this one): {fastest['display_name']}, "
            f"{fastest['seconds']:.2f}s — {_versus(seconds, fastest['seconds'], 'the fastest this season')}"
        )
    if posted_by_commissioner:
        lines.append("The commissioner had to upload this video for them")
    people = await pronouns.people_for(conn, {owner_id: owner_name})
    if people:
        lines.append(people)
    return "\n".join(lines)


def _versus(seconds: float, other: float, what: str) -> str:
    """The verdict on this chug's time against another, decided here so
    the model never has to compare numbers itself."""
    if seconds < other - RECORD_MARGIN_SECONDS:
        return f"this chug beat {what}"
    if seconds <= other + RECORD_MARGIN_SECONDS:
        return f"too close to call against {what} (within the camera's one-second accuracy), so it did NOT beat it"
    return f"this chug did NOT beat {what}"


async def write_roast(facts: str) -> str | None:
    if not config.ANTHROPIC_API_KEY:
        return None
    try:
        with ai_usage.tagged("chug_roast"):
            return await asyncio.wait_for(
                asyncio.to_thread(generate_narrative, ROAST_PROMPT, facts, ROAST_MAX_TOKENS),
                timeout=ROAST_TIMEOUT_SECONDS,
            )
    except Exception:
        logger.warning("Chug roast generation failed or timed out", exc_info=True)
        return None
