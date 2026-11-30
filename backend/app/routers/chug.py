"""
Chug leaderboard + Chug Analyzer upload endpoints. Every signed-in
owner is already verified against the league (see app/routers/auth.py),
so a successful upload immediately pays down that owner's real
outstanding chug debt (app/domain/chug_standing.py's record_completed_chug)
with no separate "mark complete" step — a real chug posted with nothing
owed still counts toward lifetime_completed, just with no debt effect
(the "for funsies" case, an explicit product decision).
"""
import asyncio
import json
import logging
import os
import tempfile
import uuid
from datetime import datetime
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.auth.config import SessionConfig
from app.auth.league_context import (
    require_active_league_id,
    require_league_access,
    is_site_admin,
    optional_session_payload,
    require_league_commissioner,
    resolve_owner_id,
)
from app.auth.session import decode_session_token, get_session_token, decode_ticket_token
from app.config import _require
from app.db import get_pool
from app.domain.chug_deadline import deadline_from_week_games, get_mnf_deadline, is_past_mnf_deadline
from app.chug_analyzer.scoring import final_grade
from app.domain import chug_hype, chug_record, chug_roast
from app.domain.chug_leaderboard import build_chug_leaderboard
from app.domain.chug_ledger import build_chug_ledger
from app.domain.chug_standing import (
    FINE_PER_CHUG,
    apply_correction,
    clear_fine,
    record_completed_chug,
    record_manual_payment,
    undo_week,
    waive_deadline_doubling,
)
from app.notifications.chug_events import notify_chug_cheered, notify_chug_posted, notify_record_review
from app.providers import chug_storage
from app.providers.chug_analyzer_bridge import run_chug_analysis
from app.providers.nfl_scoreboard import get_nfl_scoreboard, get_week_scoreboard
from app.queries import chug as chug_queries
from app.queries import league as league_queries

logger = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

router = APIRouter(prefix="/chug", tags=["chug"])

# Same three extensions the Discord bot's chug_watcher.py looked for.
VIDEO_EXTENSIONS = (".mp4", ".mov", ".m4v")
MAX_UPLOAD_BYTES = 500 * 1024 * 1024  # a modern phone's 4K clip can be 100MB+ for a few seconds
# Comfortably under Railway's real 5-minute no-data-transferred cutoff
# (see upload_chug's own docstring) — a module-level constant so tests
# can shrink it rather than actually waiting on the real interval.
UPLOAD_HEARTBEAT_SECONDS = 20


def _decode_session(token: str | None) -> dict | None:
    if not token:
        return None
    config = SessionConfig()
    return decode_session_token(config.session_secret, token)


@router.get("/seasons")
async def chug_seasons(league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    """Your league's chug seasons (it used to list League #1's for
    everyone, 2026-10-28)."""
    async with pool.acquire() as conn:
        rows = await chug_queries.list_chug_seasons(conn, league_id)
    return {"seasons": [r["season"] for r in rows]}


@router.get("/leaderboard")
async def chug_leaderboard(
    season: int | None = None, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    """Who owes/has paid real chug fines — genuinely private, socially
    and financially sensitive per-league data. Used to fall back to
    League 1's real leaderboard for a signed-out visitor or any signed-
    in-but-not-a-member account via resolve_active_league_id's public
    fallback (2026-09 audit, same root cause as league.py's — see that
    router's module docstring); now requires real membership like
    everything else league-private."""
    active_season = int(_require("ACTIVE_SEASON"))
    async with pool.acquire() as conn:
        leaderboard = await build_chug_leaderboard(conn, active_season, season, league_id)
    return {"season": season, "leaderboard": leaderboard}


@router.get("/ledger")
async def chug_ledger(
    season: int | None = None, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    """Why each owner owes what they owe (app/domain/chug_ledger.py) —
    every week's earned chugs with the starters behind them, each
    deadline's doubling or fine, and chugs posted. Same league-members-
    only gate as the leaderboard it explains. Defaults to the active
    season."""
    active_season = int(_require("ACTIVE_SEASON"))
    scope = season if season is not None else active_season
    async with pool.acquire() as conn:
        ledger = await build_chug_ledger(conn, scope, active_season, league_id)
    return {"season": scope, "owners": {str(owner_id): events for owner_id, events in ledger.items()}}


@router.get("/feed")
async def chug_feed(
    request: Request, season: int | None = None, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    """Individual graded chugs, newest first — the "Recent Chugs" list,
    distinct from /chug/leaderboard's per-owner season totals. Videos
    aren't included directly (has_video just says whether one exists);
    a viewer fetches a playable URL per-chug from GET /chug/{id}/video
    only once they actually open it, so this stays cheap regardless of
    how many chugs have video. `cheers` is who cheered it and
    `cheered` whether the viewer did, `mine` whether it's theirs."""
    payload = optional_session_payload(request)
    async with pool.acquire() as conn:
        rows = await chug_queries.list_recent_chugs(conn, league_id, season)
        cheers = await chug_queries.get_chug_cheers(conn, [r["id"] for r in rows])
        viewer = await resolve_owner_id(conn, payload) if payload else None
    return {
        "chugs": [
            {
                "id": r["id"],
                "owner_id": r["owner_id"],
                "owner_name": r["owner_name"],
                "week": r["week"],
                "final_score": r["final_score"],
                "seconds": float(r["chug_time_seconds"]) if r["chug_time_seconds"] is not None else None,
                # null, or "pending" / "confirmed" / "rejected" once it beat
                # the league record (app/domain/chug_record.py).
                "record_review": r["record_review"],
                "created_at": r["created_at"].isoformat(),
                "has_video": r["has_video"],
                "roast": r["roast"],
                "hype_detail": json.loads(r["hype_detail"]) if r["hype_detail"] else None,
                "cheers": cheers.get(r["id"], []),
                "cheered": any(c["owner_id"] == viewer for c in cheers.get(r["id"], [])),
                "mine": r["owner_id"] == viewer,
            }
            for r in rows
        ]
    }


@router.post("/{chug_id}/cheers")
async def cheer_chug(chug_id: int, request: Request, pool=Depends(get_pool)):
    """Toggles the viewer's Cheers on someone else's chug — we watched
    it, we liked it (2026-11-09). The first cheers tells the chugger."""
    payload = _decode_session(get_session_token(request))
    if payload is None:
        raise HTTPException(status_code=401, detail="Not signed in")
    async with pool.acquire() as conn:
        league_id = await require_active_league_id(conn, payload)
        owner_id = await resolve_owner_id(conn, payload)
        if owner_id is None:
            raise HTTPException(status_code=403, detail="You're not on a team in this league")
        chug = await chug_queries.get_chug_for_cheers(conn, chug_id, league_id)
        if chug is None:
            raise HTTPException(status_code=404, detail="Chug not found")
        if chug["owner_id"] == owner_id:
            raise HTTPException(status_code=400, detail="You can't cheers your own chug")
        cheered = await chug_queries.toggle_chug_cheers(conn, chug_id, owner_id)
        cheers = (await chug_queries.get_chug_cheers(conn, [chug_id])).get(chug_id, [])
        if cheered:
            name = next((c["name"] for c in cheers if c["owner_id"] == owner_id), "Someone")
            await notify_chug_cheered(conn, league_id, chug_id, chug["owner_id"], name)
    return {"cheered": cheered, "cheers": cheers}


@router.get("/{chug_id}/video")
async def chug_video(chug_id: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    """Exchanges a chug's stored object key for a short-lived presigned
    URL, after proving the requester is a real member of the league
    this chug belongs to — chug_queries.get_chug_video_key scopes the
    lookup by league_id so guessing another league's chug id never
    works. The presigned URL itself (not this endpoint) is what the
    frontend's <video> tag actually plays from — see
    app/providers/chug_storage.py for why: it supports byte-range
    requests (seeking/scrubbing) natively, which proxying bytes through
    this backend would not."""
    async with pool.acquire() as conn:
        video_key = await chug_queries.get_chug_video_key(conn, chug_id, league_id)
    if video_key is None:
        raise HTTPException(status_code=404, detail="No video for this chug")
    url = await asyncio.to_thread(chug_storage.presigned_video_url, video_key)
    return {"url": url, "expires_in": chug_storage.PRESIGNED_URL_TTL_SECONDS}


@router.get("/deadline")
async def chug_deadline(request: Request, league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    """When this week's chugs are due by (Jeffrey's Rule — see
    app/domain/chug_deadline.py) — real ESPN Monday Night Football
    kickoff, not a guessed fixed time. league_id is otherwise unused
    (the deadline itself is the same NFL-wide fact for every league)
    but kept for the same signed-in-with-real-membership gate every
    other /chug endpoint already has, rather than exposing this to
    anyone unauthenticated — it's now also what scopes the has-any-debt
    check below to this league.

    2026-09-12 fix, real report: this used to compute and return a real
    deadline every single week of the season, including before Week 1
    has even finished — chug_debt.py's compute_chug_debts_for_week
    doesn't create the season's first real chug_debts row until the
    first week is_week_final, so a member could see a live countdown
    days before anyone could possibly owe a chug yet. `deadline` is now
    null until at least one row exists in chug_debts for this league/
    season — the same table (and the same "nothing owed yet" concept)
    every other /chug endpoint already reads from.

    2026-09-15 fix, real report: once a week's deadline was actually
    settled, this kept reading get_nfl_scoreboard() — ESPN's own public
    "current week" endpoint, which is stuck on the just-finished week
    until ESPN itself flips it (the same unreliable signal fixed
    elsewhere for narrative/settlement) — and computed a "now"-anchored
    deadline off it, which on a Tue/Wed always resolves to the Monday
    that JUST passed. That showed "chug time" the entire week even
    though the next real deadline was days away. Now prefers this
    league's own cached current_week (already advanced past settlement
    by the week-settlement job) and reads the Monday kickoff straight
    out of THAT week's real schedule."""
    active_season = int(_require("ACTIVE_SEASON"))
    async with pool.acquire() as conn:
        # A house rule (2026-10): leagues that haven't turned it on
        # never see a countdown.
        if not await conn.fetchval("SELECT chug_enabled FROM leagues WHERE id = $1", league_id):
            return {"deadline": None, "is_past": False, "mine": None}
        any_debt_assigned = await conn.fetchval(
            "SELECT 1 FROM chug_debts WHERE season = $1 AND league_id = $2 LIMIT 1",
            active_season, league_id,
        )
        if not any_debt_assigned:
            return {"deadline": None, "is_past": False, "mine": None}
        cached_week = await league_queries.get_cached_current_week(conn, active_season)
        # The caller's own balance, for the countdown card's "You owe"
        # line — the same chug_standing numbers the leaderboard shows.
        mine = None
        payload = _decode_session(get_session_token(request))
        owner_id = await resolve_owner_id(conn, payload) if payload else None
        if owner_id is not None:
            standing = (await chug_queries.get_chug_standing_by_owner(conn, active_season, league_id)).get(owner_id)
            mine = {
                "outstanding_owed": standing["outstanding_owed"] if standing else 0,
                "fined_owed": standing["fined_owed"] if standing else 0,
                "fine_amount": standing["fined_owed"] * FINE_PER_CHUG if standing else 0,
                "consecutive_missed_weeks": standing["consecutive_missed_weeks"] if standing else 0,
            }

    deadline = None
    if cached_week is not None:
        week_games = await get_week_scoreboard(week=cached_week, year=active_season)
        deadline = deadline_from_week_games(week_games)

    if deadline is not None:
        now_et = datetime.now(_ET)
        return {"deadline": deadline.isoformat(), "is_past": now_et > deadline, "mine": mine}

    games = await get_nfl_scoreboard()
    return {"deadline": get_mnf_deadline(games).isoformat(), "is_past": is_past_mnf_deadline(games), "mine": mine}


async def _process_chug_upload(video: UploadFile, payload: dict, pool, on_behalf_of: int | None = None) -> dict:
    """The real upload+analyze+record work, unchanged from before this
    endpoint became a streaming response — split out so upload_chug's
    heartbeat generator (below) can run it as a background task and
    poll it, rather than blocking on it directly. Raises HTTPException
    on a real failure; the generator catches that and re-encodes it as
    a JSON error line, since an HTTP status code can no longer change
    once a StreamingResponse has already started sending bytes.

    on_behalf_of: a commissioner posting a chug for another owner (e.g.
    one sent to them directly because the owner's own upload failed) —
    checked before the slow analysis runs, and the chug is credited to
    that owner, not the uploader."""
    if on_behalf_of is not None:
        async with pool.acquire() as conn:
            league_id = await require_league_commissioner(conn, payload)
            on_team = await conn.fetchval(
                "SELECT 1 FROM teams_by_season WHERE owner_id = $1 AND league_id = $2 LIMIT 1",
                on_behalf_of, league_id,
            )
        if not on_team:
            raise HTTPException(status_code=404, detail="That owner isn't in this league")

    ext = os.path.splitext(video.filename or "")[1].lower()
    if ext not in VIDEO_EXTENSIONS:
        raise HTTPException(status_code=400, detail=f"Unsupported file type — expected one of {VIDEO_EXTENSIONS}")

    fd, temp_path = tempfile.mkstemp(suffix=ext)
    try:
        with os.fdopen(fd, "wb") as f:
            total = 0
            while chunk := await video.read(1024 * 1024):
                total += len(chunk)
                if total > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="Video too large (500MB max)")
                f.write(chunk)

        try:
            result = await run_chug_analysis(temp_path)
        except RuntimeError as e:
            raise HTTPException(status_code=502, detail=f"Analysis failed: {e}")

        if not result.get("can_to_mouth"):
            return {
                "can_to_mouth": False,
                "message": "Couldn't detect a clear chug in that video — try again with a clearer angle.",
            }

        active_season = int(_require("ACTIVE_SEASON"))

        # Hype is graded on what's in the video (app/domain/chug_hype.py)
        # before the score is recorded, since it's part of the final
        # grade. Its own short connection: the model call takes a few
        # seconds and shouldn't hold one. Best-effort: without a grade
        # the chug keeps the analyzer's neutral hype.
        hype = None
        try:
            async with pool.acquire() as conn:
                hype_league_id = await require_active_league_id(conn, payload)
                hype_owner_id = on_behalf_of if on_behalf_of is not None else await resolve_owner_id(conn, payload)
                hype_owner_name = await conn.fetchval(
                    "SELECT display_name FROM owners WHERE owner_id = $1", hype_owner_id
                )
                hype_context = await chug_hype.gather_context(
                    conn, owner_id=hype_owner_id, owner_name=hype_owner_name or "The chugger",
                    season=active_season, league_id=hype_league_id,
                )
            hype = await chug_hype.grade_hype(temp_path, result, hype_context)
        except HTTPException:
            raise
        except Exception:
            logger.warning("Chug hype grading setup failed", exc_info=True)
        if hype:
            result = {
                **result,
                "hype_score": hype["score"],
                "final": final_grade(result["time_score"], result["smoothness_score"], hype["score"]),
            }
        hype_detail = {k: v for k, v in hype.items() if k != "score"} if hype else None

        async with pool.acquire() as conn:
            league_id = await require_active_league_id(conn, payload)
            owner_id = on_behalf_of if on_behalf_of is not None else await resolve_owner_id(conn, payload)
            # chug_scores is keyed on owner_id; discord_user_id is only
            # kept for history, so owners who never linked Discord can post
            # too (Ryan, 2026-11-16).
            owner_row = await conn.fetchrow(
                "SELECT discord_user_id, display_name FROM owners WHERE owner_id = $1", owner_id
            )
            if owner_row is None:
                raise HTTPException(status_code=404, detail="Owner not found")
            discord_user_id = owner_row["discord_user_id"]
            week = await league_queries.get_cached_current_week(conn, active_season)

            # Uploaded (if storage is configured) before the DB insert so
            # the row's video_url is set in the same write, rather than a
            # second UPDATE after the fact. A storage failure here never
            # blocks the chug from being scored/recorded — the grade and
            # debt payoff are the part that actually matters; the video is
            # a bonus that degrades to "no video" the same way it always
            # has when storage isn't configured at all (see
            # app/providers/chug_storage.py's chug_storage_configured()).
            video_key = None
            if chug_storage.chug_storage_configured():
                video_key = chug_storage.object_key(league_id, active_season, week, uuid.uuid4().hex, ext)
                try:
                    await asyncio.to_thread(chug_storage.upload_video, temp_path, video_key, ext)
                except Exception:
                    logger.exception("Failed to upload chug video to storage (key=%s)", video_key)
                    video_key = None

            row = await chug_queries.insert_chug_score(
                conn, owner_id, discord_user_id, active_season, week,
                result["duration_seconds"], result["smoothness_score"], result["hype_score"], result["final"],
                league_id, video_key,
            )
            # Faster than the league record: it waits for the commissioner
            # to watch it before it counts (app/domain/chug_record.py).
            beaten_record = await chug_record.flag_if_record(conn, row["id"], league_id, result["duration_seconds"])
            if hype_detail:
                try:
                    await conn.execute(
                        "UPDATE chug_scores SET hype_detail = $1::jsonb WHERE id = $2", json.dumps(hype_detail), row["id"]
                    )
                except Exception:
                    logger.warning("Saving chug hype detail failed (chug %s)", row["id"], exc_info=True)

            owed_before = await conn.fetchval(
                "SELECT outstanding_owed FROM chug_standing WHERE season = $1 AND owner_id = $2 AND league_id = $3",
                active_season, owner_id, league_id,
            ) or 0
            await record_completed_chug(conn, active_season, owner_id, league_id)
            owed_after = await conn.fetchval(
                "SELECT outstanding_owed FROM chug_standing WHERE season = $1 AND owner_id = $2 AND league_id = $3",
                active_season, owner_id, league_id,
            ) or 0

            # Best-effort, after the chug is fully recorded — a push
            # failure here must never affect the grade/debt result
            # already returned to the uploader (see chug_events.py's
            # own docstring).
            await notify_chug_posted(
                conn, active_season, league_id, owner_id, owner_row["display_name"], result["final"],
                video_key is not None, row["id"],
            )
            if beaten_record is not None:
                await notify_record_review(
                    conn, league_id, row["id"], owner_row["display_name"], result["duration_seconds"],
                    beaten_record["display_name"], beaten_record["seconds"],
                )

            # Facts for the AI write-up (app/domain/chug_roast.py) — read
            # here while the connection's open; the model call itself
            # happens below, after it's released. Best-effort throughout.
            roast_facts = None
            try:
                fined_owed = await conn.fetchval(
                    "SELECT fined_owed FROM chug_standing WHERE season = $1 AND owner_id = $2 AND league_id = $3",
                    active_season, owner_id, league_id,
                ) or 0
                roast_facts = await chug_roast.gather_facts(
                    conn, chug_id=row["id"], owner_id=owner_id, owner_name=owner_row["display_name"],
                    season=active_season, league_id=league_id, result=result, owed_before=owed_before,
                    owed_after=owed_after, fined_owed=fined_owed, posted_by_commissioner=on_behalf_of is not None,
                    hype_detail=hype_detail, record_pending=beaten_record is not None,
                )
            except Exception:
                logger.warning("Gathering chug roast facts failed (chug %s)", row["id"], exc_info=True)

        roast = await chug_roast.write_roast(roast_facts) if roast_facts else None
        if roast:
            try:
                async with pool.acquire() as conn:
                    await conn.execute("UPDATE chug_scores SET roast = $1 WHERE id = $2", roast, row["id"])
            except Exception:
                logger.warning("Saving chug roast failed (chug %s)", row["id"], exc_info=True)

        return {
            "can_to_mouth": True,
            "id": row["id"],
            "duration_seconds": result["duration_seconds"],
            "time_score": result["time_score"],
            "smoothness_score": result["smoothness_score"],
            "hype_score": result["hype_score"],
            # Content grade breakdown {self_roast, comedy, commitment,
            # verdict, quote}, or null if it couldn't be graded.
            "hype_detail": hype_detail,
            "final_score": result["final"],
            "created_at": row["created_at"].isoformat(),
            "has_video": video_key is not None,
            # Did this chug actually pay down a real debt, or was it "for
            # funsies" (nothing owed)? owed_before/after let the frontend
            # say which, instead of guessing.
            "chugs_owed_before": owed_before,
            "chugs_owed_after": owed_after,
            # "pending" when it beat the league record and is waiting on
            # the commissioner, else null.
            "record_review": "pending" if beaten_record is not None else None,
            # Short AI trash-talk take on this chug, or null (no API
            # key, generation failed or timed out).
            "roast": roast,
        }
    finally:
        # The upload above reads temp_path via a subprocess call and
        # boto3's own upload_file — both finish before this runs, so
        # it's always safe to clean up here regardless of which path
        # through the try block was taken.
        os.remove(temp_path)


@router.post("/upload")
async def upload_chug(
    request: Request,
    video: UploadFile = File(...),
    ticket: str | None = None,
    owner_id: int | None = None,
    pool=Depends(get_pool),
):
    """A real 2026-09 incident: a chug upload+analysis can run long
    enough — a slow mobile upload, or a longer video's analysis — to
    hit Railway's real "closes the connection after 5 minutes with no
    data transferred" limit (see docs.railway.com/guides/
    ai-chatbot-streaming#streaming-and-railways-request-timeouts).
    Nothing was ever sent back to the browser until the very end, so a
    slow-but-otherwise-fine upload looked completely idle to Railway's
    edge for however long the real work took — reported client-side as
    a generic "Load failed," not a clean HTTP error, because the
    connection was killed mid-flight rather than the server ever
    getting the chance to respond.

    Streamed as newline-delimited text instead: a single space every
    ~20s while the real work (_process_chug_upload) is still running,
    keeping the connection provably non-idle regardless of how long
    upload+analysis actually takes (bounded only by Railway's separate,
    much longer 15-minute absolute cap), then one final line — the real
    JSON result, exactly the same shape this endpoint always returned —
    once it's done. ChugUpload.tsx reads the whole body as text and
    parses just the last non-blank line.

    owner_id (optional, commissioner-only): credit the chug to that
    owner instead of the uploader — see _process_chug_upload.
    """
    payload = _decode_session(get_session_token(request))
    if payload is None and ticket:
        # Same fallback as chat_ws — a direct browser->backend upload
        # is a cross-site request just like the WebSocket handshake,
        # so it hits the same Safari ITP cookie-blocking problem. See
        # app/auth/session.py and /auth/ticket in app/routers/auth.py.
        config = SessionConfig()
        payload = decode_ticket_token(config.session_secret, ticket, expected_purpose="chug_upload")
    if payload is None:
        raise HTTPException(status_code=401, detail="Not signed in")

    async def stream():
        task = asyncio.ensure_future(_process_chug_upload(video, payload, pool, owner_id))
        while not task.done():
            _, pending = await asyncio.wait({task}, timeout=UPLOAD_HEARTBEAT_SECONDS)
            if pending:
                yield " "
        try:
            result = await task
            yield "\n" + json.dumps(result)
        except HTTPException as e:
            yield "\n" + json.dumps({"can_to_mouth": False, "error": True, "status": e.status_code, "message": e.detail})

    return StreamingResponse(stream(), media_type="text/plain")


async def _require_chug_manager(conn, payload: dict) -> int:
    """The chug balance tools (Paid, Correction, Remove doubling, fine
    clearing, undo week) are for the active league's commissioner or a
    site admin. Returns the active league."""
    league_id = await require_active_league_id(conn, payload)
    if await is_site_admin(conn, payload["user_id"]):
        return league_id
    return await require_league_commissioner(conn, payload)


class CorrectionIn(BaseModel):
    # Chugs to add (+) or remove (-).
    amount: int = Field(ge=-50, le=50)
    note: str | None = Field(default=None, max_length=200)


@router.post("/standing/{owner_id}/correction")
async def correct_chug_balance(owner_id: int, body: CorrectionIn, request: Request, pool=Depends(get_pool)):
    """Commissioner/admin-only: a straight fix to an owner's chug balance
    (app/domain/chug_standing.py's apply_correction), recorded in the
    chug history as a "Correction" with its note — kept apart from a
    real payment, which is POST /standing/{owner_id}/record-payment
    ("Paid")."""
    payload = _decode_session(get_session_token(request))
    if payload is None:
        raise HTTPException(status_code=401, detail="Not signed in")
    if body.amount == 0:
        raise HTTPException(status_code=422, detail="Add or remove at least one chug")

    active_season = int(_require("ACTIVE_SEASON"))
    async with pool.acquire() as conn:
        league_id = await _require_chug_manager(conn, payload)
        on_team = await conn.fetchval(
            "SELECT 1 FROM teams_by_season WHERE owner_id = $1 AND league_id = $2 LIMIT 1", owner_id, league_id
        )
        if not on_team:
            raise HTTPException(status_code=404, detail="That owner isn't in this league")
        applied = await apply_correction(
            conn, active_season, owner_id, body.amount, (body.note or "").strip() or None, league_id, payload["user_id"]
        )
    return {"owner_id": owner_id, "applied": applied}


@router.post("/standing/{owner_id}/clear-fine")
async def clear_chug_fine(owner_id: int, request: Request, amount: int | None = None, pool=Depends(get_pool)):
    """Commissioner-only: marks a real-life fine payment by reducing
    fined_owed. A fined chug can only ever be cleared this way — never
    by completing a real chug (see app/domain/chug_standing.py) — so
    this is deliberately not self-serve."""
    payload = _decode_session(get_session_token(request))
    if payload is None:
        raise HTTPException(status_code=401, detail="Not signed in")

    active_season = int(_require("ACTIVE_SEASON"))
    async with pool.acquire() as conn:
        league_id = await _require_chug_manager(conn, payload)
        cleared = await clear_fine(conn, active_season, owner_id, amount, league_id, payload["user_id"])

    return {"owner_id": owner_id, "cleared": cleared}


@router.post("/standing/{owner_id}/record-payment")
async def record_chug_payment(owner_id: int, request: Request, amount: int = 1, pool=Depends(get_pool)):
    """Commissioner-only: marks a real chug debt as settled outside the
    app -- paid in cash, or done in person with no video kept. The only
    other path (besides a real video clearing /chug/upload) that can
    reduce outstanding_owed; deliberately separate from clear-fine,
    which only ever touches fined_owed. Before the MNF deadline, this
    matters beyond bookkeeping: settle_deadline_for_week doubles
    whatever's still outstanding at kickoff, so an off-app payment that
    never gets recorded here looks identical to a missed week and gets
    doubled regardless of whether it was actually paid."""
    payload = _decode_session(get_session_token(request))
    if payload is None:
        raise HTTPException(status_code=401, detail="Not signed in")

    active_season = int(_require("ACTIVE_SEASON"))
    async with pool.acquire() as conn:
        league_id = await _require_chug_manager(conn, payload)
        applied = await record_manual_payment(conn, active_season, owner_id, amount, league_id, payload["user_id"])

    return {"owner_id": owner_id, "applied": applied}


@router.post("/standing/{owner_id}/waive-doubling")
async def waive_chug_doubling(owner_id: int, week: int, request: Request, pool=Depends(get_pool)):
    """Commissioner-only: reverses one week's MNF doubling for one owner
    whose chug really was done in time but didn't get credited (see
    app/domain/chug_standing.py's waive_deadline_doubling)."""
    payload = _decode_session(get_session_token(request))
    if payload is None:
        raise HTTPException(status_code=401, detail="Not signed in")

    active_season = int(_require("ACTIVE_SEASON"))
    async with pool.acquire() as conn:
        league_id = await _require_chug_manager(conn, payload)
        waived = await waive_deadline_doubling(conn, active_season, week, owner_id, league_id)

    return {"owner_id": owner_id, "week": week, "waived": waived}


@router.post("/standing/undo-week")
async def undo_chug_week(week: int, request: Request, pool=Depends(get_pool)):
    """Commissioner-only correction tool: reverses one week's auto-
    computed chug debt entirely — every owner's running balance is
    rolled back by exactly what that week added, and the week's
    chug_debts/chug_debt_accruals rows are removed. For a week that got
    computed against data that wasn't real yet (e.g. a manual sync run
    before that week's actual games were played, where every honest
    0-point score got misread as a chug-worthy zero — see
    app/domain/chug_standing.py's undo_week docstring for the real
    2026-09 incident this was built for)."""
    payload = _decode_session(get_session_token(request))
    if payload is None:
        raise HTTPException(status_code=401, detail="Not signed in")

    active_season = int(_require("ACTIVE_SEASON"))
    async with pool.acquire() as conn:
        league_id = await _require_chug_manager(conn, payload)
        reverted = await undo_week(conn, active_season, week, league_id)

    return {"season": active_season, "week": week, "owners_reverted": reverted}


class RecordReviewIn(BaseModel):
    # The real time, read off the video; omitted to confirm the camera's.
    seconds: float | None = Field(default=None, ge=0.5, le=120)


@router.post("/{chug_id}/record-review")
async def review_chug_record(chug_id: int, body: RecordReviewIn, request: Request, pool=Depends(get_pool)):
    """The commissioner's call on a chug that beat the league record:
    Confirm (no seconds) or Fix time (the real seconds, which re-scores
    the grade). It's the record only if it still beats it afterwards.
    Works on any chug, so a wrong time can be fixed after the fact too."""
    payload = _decode_session(get_session_token(request))
    if payload is None:
        raise HTTPException(status_code=401, detail="Not signed in")
    async with pool.acquire() as conn:
        league_id = await _require_chug_manager(conn, payload)
        reviewed = await chug_record.review_record(conn, chug_id, league_id, payload["user_id"], body.seconds)
    if reviewed is None:
        raise HTTPException(status_code=404, detail="Chug not found")
    return reviewed
