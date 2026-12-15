"""
Session-aware "my stuff" endpoints — the homepage hero
(app/domain/your_week.py) and My Team (roster + real lineup/free-agent
management). Same cookie-decode pattern as /auth/me (app/routers/auth.py);
kept separate since this is homepage/dashboard data, not identity itself.

/team/lineup/* is backed entirely by our own `current_rosters` table
(app/domain/lineup_engine.py) — this used to go through ESPNLineupClient
(a real write to ESPN's private API), which this app retired once it
became clear a single shared ESPN session can't act on every owner's
behalf (see git history / ESPN_LINEUP_WRITE.md for the full story).
There is no external write anymore for lineup moves, so there's no
credential problem, no dry-run flag, and no cross-owner fallback
message to worry about — a lineup move is just a plain DB UPDATE.

/team/free-agents (GET) and /team/free-agents/add (POST) are
Sleeper-sourced (sleeper_player_id), backed by current_rosters, and
/add is a REAL write — no more preview-only. This used to be a
two-track situation (an OLD, ESPN-sourced, preview-only
/team/free-agents/preview-add fed the public /free-agents browse page,
since the ESPN player_id it used didn't reliably cross-reference to a
sleeper_player_id) — resolved by rebuilding the free-agent browse page
itself on this Sleeper-sourced pool instead (FreeAgentsList.tsx),
retiring the old ESPN-preview path entirely rather than leaving it
around unused.

Every endpoint resolves owner_id (and from it, team_id) from the
session — never trusts a client-supplied team/owner id, same discipline
as keepers.py/settings.py.
"""
import asyncio
import json

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.auth.config import SessionConfig
from app.auth.league_context import require_active_league_id, resolve_owner_id
from app.auth.session import decode_session_token, get_session_token
from app.config import _require
from app.db import get_pool, on_own_conn
from app.domain import league_format
from app.domain.headshots import headshot_url
from app.domain import lineup_engine
from app.domain import player_views
from app.domain import trending
from app.domain import waivers
from app.domain.waiver_settings import get_waiver_settings
from app.domain.lineup_exceptions import (
    AmbiguousDisplacementError,
    LineupError,
    LineupLockedError,
    PlayerAlreadyRosteredError,
    PlayerNotDraftableError,
    PlayerNotOnRosterError,
    PlayerOnWaiversError,
    RosterConfigNotFoundError,
    RosterFullError,
    SlotIneligibleError,
)
from app.domain.nfl_schedule import live_status_by_pro_team, locked_pro_teams, schedule_lookup_by_pro_team
from app.domain.waiver_exceptions import (
    ClaimNotCancellableError,
    ClaimNotFoundError,
    ClaimOrderError,
    DuplicateClaimError,
    PlayerNotOnWaiversError,
    WaiverError,
)
from app.domain.your_week import build_your_week
from app.providers.espn.player_info import get_bulk_ownership
from app.domain.live_injuries import get_injury_states
from app.domain.live_projection import game_clock_by_pro_team, live_projection
from app.providers.nfl_scoreboard import get_nfl_scoreboard, get_week_scoreboard
from app.queries import league as league_queries
from app.queries import leagues as league_queries_leagues
from app.queries import team_position_rankings as position_rankings_queries
from app.routers.lineup_shared import map_lineup_error

router = APIRouter(prefix="/me", tags=["me"])

# Defense-vs-position matchup rank only applies to these positions — see
# migration 465f0b1ffe3f for why D/ST is deliberately excluded.
_POSITION_RANK_ELIGIBLE = {"QB", "RB", "WR", "TE", "K"}


def _require_session(request: Request) -> dict:
    token = get_session_token(request)
    if not token:
        raise HTTPException(status_code=401, detail="Not signed in")
    config = SessionConfig()
    payload = decode_session_token(config.session_secret, token)
    if payload is None:
        raise HTTPException(status_code=401, detail="Session expired or invalid")
    return payload


async def _require_my_team(payload: dict, active_season: int) -> tuple[int, str, int]:
    """Internal team_id (teams_by_season.id — what current_rosters keys
    on), not espn_team_id. Every /me/team/* route needs this instead
    now that nothing here calls ESPN. Also resolves league_id from the
    session (never a client-supplied value — see app/auth/
    league_context.py) and returns it alongside, so callers that need
    it (lineup moves, free-agent adds) don't have to look it up twice."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        league_id = await require_active_league_id(conn, payload)
        team = await conn.fetchrow(
            "SELECT id, team_name FROM teams_by_season WHERE season = $1 AND owner_id = $2 AND league_id = $3",
            active_season, payload["owner_id"], league_id,
        )
    if team is None:
        raise HTTPException(status_code=404, detail="No team found for this owner")
    return team["id"], team["team_name"], league_id


async def _forbid_in_offseason(conn, season: int, league_id: int) -> None:
    """A league with the offseason roster lock on takes no pickups
    between the end of the season and the draft (app/domain/offseason.py)."""
    from app.domain import offseason

    if message := await offseason.pickups_blocked(conn, season, league_id):
        raise HTTPException(status_code=409, detail=message)


async def _forbid_in_best_ball(conn, league_id: int, kind: str) -> None:
    """Best ball (2026-10): lineups set themselves and rosters are set at
    the draft — refuse a lineup move ("lineup") or an add/drop/claim
    ("roster") with a plain explanation."""
    message = await league_format.best_ball_block(conn, league_id, kind)
    if message:
        raise HTTPException(status_code=409, detail=message)


def _map_lineup_error(e: Exception) -> HTTPException:
    if isinstance(e, PlayerNotOnRosterError):
        return HTTPException(status_code=404, detail=str(e))
    if isinstance(e, (SlotIneligibleError, AmbiguousDisplacementError)):
        return HTTPException(status_code=400, detail=str(e))
    if isinstance(e, (LineupLockedError, PlayerOnWaiversError)):
        return HTTPException(status_code=409, detail=str(e))
    if isinstance(e, RosterConfigNotFoundError):
        return HTTPException(status_code=409, detail=str(e))
    if isinstance(e, PlayerNotDraftableError):
        return HTTPException(status_code=404, detail=str(e))
    if isinstance(e, PlayerAlreadyRosteredError):
        return HTTPException(status_code=400, detail=str(e))
    return HTTPException(status_code=400, detail=str(e))


def _map_waiver_error(e: Exception) -> HTTPException:
    if isinstance(e, (ClaimNotFoundError, PlayerNotOnRosterError)):
        return HTTPException(status_code=404, detail=str(e))
    if isinstance(e, ClaimOrderError):
        return HTTPException(status_code=409, detail=str(e))
    if isinstance(e, (PlayerNotOnWaiversError, DuplicateClaimError, ClaimNotCancellableError)):
        return HTTPException(status_code=400, detail=str(e))
    return HTTPException(status_code=400, detail=str(e))


async def _locked_pro_teams_for_current_week(conn, active_season: int) -> frozenset[str]:
    """The server-side half of the per-player lineup lock: every real
    NFL team whose game has already kicked off in the league's current
    fantasy week. Best-effort, same disclosed trade-off as my_team's
    own scoreboard fetch above — a flaky/unreachable ESPN scoreboard
    fails OPEN (no lock enforced) rather than blocking every lineup
    edit in the app, since this is a fairness safeguard, not the
    primary gate on roster integrity. Free-agent waiver locking uses
    _waiver_locked_pro_teams below instead, which also covers the week
    that just ended — never feed that into the lineup lock, or every
    team from last week reads as "game already started" for the new
    week's lineups (real 2026-09-23 bug). The week is the lineup week:
    next week's games as soon as the current week's last game ends."""
    lineup_week = await league_queries.get_lineup_week(conn, active_season)
    if lineup_week is None:
        return frozenset()
    try:
        games = await get_week_scoreboard(lineup_week, active_season)
    except Exception:
        return frozenset()
    return locked_pro_teams(games)


async def _waiver_locked_pro_teams(conn, active_season: int, league_id: int | None = None) -> frozenset[str]:
    """The free-agent waiver-lock trigger (waivers.ensure_waiver_clock_
    if_game_locked and the free-agent list's game_locked flag) — NOT
    the lineup lock above. Same best-effort, fail-open lookup, plus the
    2026-09-22 rollover fallback: league_state.current_week advances the
    instant a week's games go Final, so the week that just ended still
    counts until its own Wednesday-3am-ET waiver clear (see
    waivers.waiver_locked_pro_teams). 2026-09-23: that fallback used to
    live in the lineup lock too, with no end — blocking every week-3
    lineup move and keeping every free agent a claim past the clear."""
    current_week = await league_queries.get_cached_current_week(conn, active_season)
    if current_week is None:
        return frozenset()
    try:
        games = await get_week_scoreboard(current_week, active_season)
    except Exception:
        return frozenset()
    prior_games = None
    if current_week > 1 and not locked_pro_teams(games):
        try:
            prior_games = await get_week_scoreboard(current_week - 1, active_season)
        except Exception:
            prior_games = None
    settings = await get_waiver_settings(conn, league_id) if league_id is not None else None
    return waivers.waiver_locked_pro_teams(games, prior_games, all_teams=await waivers.all_pro_teams(conn), settings=settings)


async def _espn_ids_for(conn, sleeper_player_ids: list[str]) -> dict[str, int]:
    rows = await conn.fetch(
        "SELECT sleeper_player_id, espn_player_id FROM players "
        "WHERE sleeper_player_id = ANY($1::text[]) AND espn_player_id IS NOT NULL",
        sleeper_player_ids,
    )
    return {r["sleeper_player_id"]: r["espn_player_id"] for r in rows}


def _roster_entry_dict(entry: dict) -> dict:
    return {
        "player_id": entry["sleeper_player_id"],
        "player_name": entry["player_name"],
        "lineup_slot": entry["lineup_slot"],
        "position": entry["position"],
        "pro_team": entry["pro_team"],
        "injury_status": entry["injury_status"],
        "acquired_via": entry["acquired_via"],
        # Taxi squad eligibility (dynasty, 2026-10): first- or second-year.
        "years_exp": entry.get("years_exp"),
        # This week's practice report ("Full" / "Limited" / "DNP").
        "practice_participation": entry.get("practice_participation"),
        # Only present when the caller resolved a current week and
        # attached these (see my_team below) — every other lineup/free-
        # agent endpoint's entries won't have these keys at all, so
        # .get() rather than [] keeps this one shared dict-builder
        # working for both cases. points comes back as a Postgres
        # NUMERIC (Decimal) or None from the LEFT JOIN — cast to float
        # so it's never a mix of the two across rows.
        "points": float(entry["points"]) if entry.get("points") is not None else None,
        # players.projected_avg_points (ESPN's own per-game average —
        # see app/domain/player_projections.py) — only present on the
        # plain GET /team read, same "only present when the caller
        # resolved a current week" shape as points above. A real 2026-09
        # gap: the My Team roster view had no projection at all before
        # this, so an owner setting their lineup couldn't see projected
        # points anywhere on the page.
        "points_projected": (
            float(entry["points_projected"]) if entry.get("points_projected") is not None else None
        ),
        # Live projection + in-game injury — only on GET /team with a
        # resolved week, same convention as points_projected above.
        "live_projected": entry.get("live_projected"),
        "in_game_injury": entry.get("in_game_injury"),
        "next_opponent": entry.get("next_opponent"),
        "game_time": entry.get("game_time"),
        "opponent_position_rank": entry.get("opponent_position_rank"),
        "bye_week": entry.get("bye_week"),
        "on_bye": entry.get("on_bye", False),
        "headshot_url": entry.get("headshot_url"),
        "on_offense": entry.get("on_offense", False),
        "is_redzone": entry.get("is_redzone", False),
        # Only meaningful (and only ever True) on the plain GET /team
        # read for the live current week — see my_team above. Absent
        # elsewhere, same "only present when the caller attached it"
        # convention as next_opponent/game_time.
        "is_locked": entry.get("is_locked", False),
    }


@router.get("/week")
async def week(request: Request):
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))

    pool = await get_pool()
    async with pool.acquire() as conn:
        league_id = await require_active_league_id(conn, payload)
        result = await build_your_week(conn, payload["owner_id"], active_season, league_id)

    if result is None:
        raise HTTPException(status_code=404, detail="No team found for this owner")
    return result


@router.get("/weeks")
async def weeks(request: Request):
    """Your Week for every league you're in (2026-12-15): the iPhone app
    runs one Lock Screen Live Activity per league with a game on, so it
    needs each league's matchup, not just the active one's. Leagues
    where you have no team this season are left out."""
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        owner_id = await resolve_owner_id(conn, payload)
        if owner_id is None:
            return {"leagues": []}
        leagues = await league_queries_leagues.list_leagues_for_user(conn, payload["user_id"])
    out = []
    for lg in leagues:
        async with pool.acquire() as conn:
            result = await build_your_week(conn, owner_id, active_season, lg["id"])
        if result is not None:
            out.append({"league_id": lg["id"], "league_name": lg["name"], "week": result})
    # Which league each of your Live Activities shows: the Lock Screen's
    # Next button turns it natively and tells the backend, so the app keeps
    # that page instead of turning it back.
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            "SELECT activity_id, league_id FROM live_activity_tokens WHERE active AND kind = 'activity' AND owner_id = $1 AND activity_id IS NOT NULL",
            owner_id,
        )
    return {"leagues": out, "following": {r["activity_id"]: r["league_id"] for r in rows}}


# Both moved to app/domain/nfl_schedule.py (2026-09) so
# app/domain/matchup_context.py can share the exact same real-scoreboard/
# live-status cross-references for the matchup screen's roster rows
# instead of a second copy of either join — kept as local aliases so
# every existing call site here (_schedule_lookup(...)/
# _live_status_lookup(...)) didn't need touching.
_schedule_lookup = schedule_lookup_by_pro_team
_live_status_lookup = live_status_by_pro_team


def _normalize_week_roster_row(row: dict) -> dict:
    """Reshapes a league_queries.get_roster_for_week row (player_id,
    points_scored — the shape every roster-history/matchup reader
    already uses) into lineup_engine.get_roster's row shape
    (sleeper_player_id, points, acquired_via) so _roster_entry_dict
    below can build the exact same response either way. acquired_via
    isn't tracked by that read path — None there is honest (this is a
    read-only historical/future view, never the edit-lineup UI, so
    "how was this player acquired" has no real use here anyway)."""
    return {
        "sleeper_player_id": row["player_id"],
        "player_name": row["player_name"],
        "lineup_slot": row["lineup_slot"],
        "position": row["position"],
        "pro_team": row["pro_team"],
        "injury_status": row["injury_status"],
        "acquired_via": None,
        "points": row.get("points_scored"),
        "points_projected": row.get("points_projected"),
    }


@router.get("/team")
async def my_team(request: Request, week: int | None = None):
    """week is optional — omitted (or equal to the season's real
    current week) means exactly what this endpoint has always meant:
    the live, editable lineup. Any OTHER week is a read-only view of
    that week's real roster (current_rosters for the live current week,
    a frozen roster_history snapshot for a past week, falling back to
    live current_rosters for a future one — see
    league_queries.get_roster_for_week) — 2026-09, matching the
    reference ESPN app's own My Team tab, which lets you page through
    real week-specific projections without leaving the roster screen.
    is_editable in the response tells the frontend whether to show the
    edit-lineup affordances at all: lineup_engine's mutation endpoints
    (move/swap/drop) have no week concept whatsoever (see that module)
    — they always act on the single live current_rosters row set, so
    editing while "looking at" a non-current week would silently apply
    to the wrong week. The frontend must hide those controls whenever
    is_editable is false; this endpoint can't enforce that itself since
    the mutation endpoints are separate calls."""
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    team_id, team_name, league_id = await _require_my_team(payload, active_season)

    # None pre-draft/pre-season (nothing synced yet) — get_roster
    # falls back to its no-score shape in that case, same as before
    # this endpoint knew about weeks at all.
    # The editable week is the lineup week: the current week, or the
    # next one once the current week's last game has ended (its lineup
    # is then the record, shown read-only like any past week).
    current_week = await on_own_conn(league_queries.get_lineup_week, active_season)
    requested_week = week if week is not None else current_week
    is_editable = current_week is None or requested_week == current_week

    async def load_roster(conn):
        if is_editable:
            return await lineup_engine.get_roster(conn, active_season, team_id, requested_week)
        raw_roster = await league_queries.get_roster_for_week(conn, active_season, team_id, requested_week)
        return [_normalize_week_roster_row(r) for r in raw_roster]

    # Per-slot capacity (e.g. RB: 2, WR: 2) — the edit-lineup UI needs
    # this to know how many occupants a slot can hold, not just who's in
    # it right now (a slot can be under-filled right after a draft).
    # None pre-draft, same as roster itself being empty then;
    # MyTeamApp.tsx's own empty-roster case already short-circuits
    # before this would matter.
    async def load_roster_slots(conn):
        raw = await conn.fetchval(
            "SELECT roster_slots FROM draft_config WHERE season = $1 AND league_id = $2", active_season, league_id
        )
        return json.loads(raw) if isinstance(raw, str) else raw

    # Defense-vs-position matchup rank ("17th vs QB") — one bulk fetch,
    # joined per-entry below by (opponent pro_team, position) once
    # next_opponent is resolved. None pre-draft (requested_week
    # unresolved yet), same guard as the scoreboard fetch below.
    async def load_rankings(conn):
        if requested_week is None:
            return {}
        return await position_rankings_queries.get_rankings(conn, active_season, requested_week)

    async def load_week_games():
        if requested_week is None:
            return []
        try:
            return await get_week_scoreboard(requested_week, active_season)
        except Exception:
            # A real scoreboard fetch failure shouldn't break loading
            # your own roster — next_opponent/game_time just stay
            # absent, same as the pre-draft case.
            return []

    # on_offense/is_redzone only ever mean something for a live game
    # happening right now — never attach them when looking at a
    # different (necessarily not-currently-live) week. Deliberately a
    # SEPARATE fetch from the requested_week-scoped `games` (not a
    # reuse of it): requested_week can be None even when is_editable is
    # True (is_editable = current_week is None or ..., so a genuinely
    # unresolved cached current_week satisfies it either way) — the
    # week-scoped fetch would then return nothing, silently leaving
    # on_offense/is_redzone unpopulated even during a real live game.
    # get_nfl_scoreboard() (no week param — "what's actually happening
    # right now," the same call AppTickerBar/game-day detection already
    # trust) has no such dependency.
    async def load_live_games():
        if not is_editable:
            return []
        try:
            return await get_nfl_scoreboard()
        except Exception:
            return []

    # Independent reads go out together (app/db.py's on_own_conn) —
    # these used to be ~8 sequential round trips.
    # The team owner's name and logo for the header avatar.
    async def load_owner(conn):
        return await conn.fetchrow(
            "SELECT o.display_name, o.logo_url FROM teams_by_season t JOIN owners o ON o.owner_id = t.owner_id "
            "WHERE t.id = $1",
            team_id,
        )

    roster, bye_weeks, roster_slots, rankings, games, live_games, owner = await asyncio.gather(
        on_own_conn(load_roster),
        on_own_conn(league_queries.get_bye_weeks, active_season),
        on_own_conn(load_roster_slots),
        on_own_conn(load_rankings),
        load_week_games(),
        load_live_games(),
        on_own_conn(load_owner),
    )
    espn_ids = await on_own_conn(_espn_ids_for, [e["sleeper_player_id"] for e in roster])
    for entry in roster:
        entry["headshot_url"] = headshot_url(
            entry["sleeper_player_id"], espn_ids.get(entry["sleeper_player_id"]), entry["position"]
        )
    injuries = (
        await on_own_conn(get_injury_states, active_season, requested_week, [e["sleeper_player_id"] for e in roster])
        if requested_week is not None
        else {}
    )

    for entry in roster:
        bye_week = bye_weeks.get(entry["pro_team"])
        if bye_week is not None:
            entry["bye_week"] = bye_week
        entry["on_bye"] = requested_week is not None and bye_week == requested_week

    if requested_week is not None:
        schedule = _schedule_lookup(games)
        game_clock = game_clock_by_pro_team(games)
        for entry in roster:
            info = schedule.get(entry["pro_team"])
            if info:
                entry.update(info)
            # Moves with the game (app/domain/live_projection.py);
            # points_projected stays the fixed pregame number.
            injury = injuries.get(entry["sleeper_player_id"])
            entry["live_projected"] = live_projection(
                entry.get("points_projected"), entry.get("points"), entry["position"],
                game_clock.get(entry["pro_team"]), injury["state"] if injury else None,
            )
            entry["in_game_injury"] = injury
            opponent_pro_team = entry.get("opponent_pro_team")
            if opponent_pro_team and entry["position"] in _POSITION_RANK_ELIGIBLE:
                entry["opponent_position_rank"] = rankings.get((opponent_pro_team, entry["position"]))
        # Surfaced only so the edit-lineup UI can show a lock affordance
        # up front rather than a surprise 409 after the tap — the real
        # enforcement lives server-side in lineup_engine's move/swap
        # (see _locked_pro_teams_for_current_week above), not here.
        if is_editable:
            locked = locked_pro_teams(games)
            for entry in roster:
                entry["is_locked"] = entry["pro_team"] in locked

    if is_editable:
        live_status = _live_status_lookup(live_games)
        for entry in roster:
            info = live_status.get(entry["pro_team"])
            if info:
                entry.update(info)

    lineup_auto = league_format.lineups_are_automatic(await on_own_conn(league_format.get_league_format, league_id))
    # Lets the claim sheet refuse "No drop" up front on a full roster.
    roster_full = await on_own_conn(waivers.roster_is_full, active_season, league_id, team_id)
    return {
        "team_name": team_name,
        "owner_name": owner["display_name"] if owner else None,
        "logo_url": owner["logo_url"] if owner else None,
        "season": active_season,
        "week": requested_week,
        "current_week": current_week,
        "is_editable": is_editable,
        # Best ball (2026-10): the best lineup is set automatically, so
        # the apps show it read-only with a note.
        "lineup_auto": lineup_auto,
        "roster": [_roster_entry_dict(e) for e in roster],
        "roster_slots": roster_slots,
        "roster_full": roster_full,
    }


@router.get("/team/ownership")
async def my_team_ownership(request: Request):
    """Real ESPN ownership%/start% for the caller's own roster —
    deliberately a separate endpoint from GET /team, not folded into
    it: this is a real, multi-second live ESPN call (get_bulk_ownership
    is synchronous — same accepted blocking-call pattern get_player_info
    already uses for the player-card feature, see player_info.py), and
    the roster itself should never wait on it. The frontend fetches
    this after the roster already renders.

    Only covers players with a resolved espn_player_id — Sleeper's own
    crosswalk covers roughly 22% of the draftable pool (see
    app/providers/sleeper/ingest.py's canary log), so most entries in
    the response are simply absent, not wrong."""
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    team_id, _, _ = await _require_my_team(payload, active_season)

    pool = await get_pool()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT cr.sleeper_player_id, p.espn_player_id
            FROM current_rosters cr
            JOIN players p ON p.sleeper_player_id = cr.sleeper_player_id
            WHERE cr.season = $1 AND cr.team_id = $2 AND p.espn_player_id IS NOT NULL
            """,
            active_season, team_id,
        )

    espn_id_to_sleeper_id = {row["espn_player_id"]: row["sleeper_player_id"] for row in rows}
    if not espn_id_to_sleeper_id:
        return {"ownership": {}}

    ownership_by_espn_id = get_bulk_ownership(list(espn_id_to_sleeper_id.keys()), season=active_season)
    return {
        "ownership": {
            espn_id_to_sleeper_id[espn_id]: data
            for espn_id, data in ownership_by_espn_id.items()
            if espn_id in espn_id_to_sleeper_id
        }
    }


class LineupMoveRequest(BaseModel):
    sleeper_player_id: str
    to_slot: str


class LineupSwapRequest(BaseModel):
    sleeper_player_id_a: str
    sleeper_player_id_b: str


@router.post("/team/lineup/preview-move")
async def preview_lineup_move(body: LineupMoveRequest, request: Request):
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    team_id, _, league_id = await _require_my_team(payload, active_season)

    pool = await get_pool()
    try:
        async with pool.acquire() as conn:
            await _forbid_in_best_ball(conn, league_id, "lineup")
            locked = await _locked_pro_teams_for_current_week(conn, active_season)
            plan = await lineup_engine.plan_move(
                conn, active_season, team_id, body.sleeper_player_id, body.to_slot,
                league_id=league_id, locked_pro_teams=locked,
            )
    except LineupError as e:
        raise _map_lineup_error(e) from e

    return {
        "player": _roster_entry_dict(plan["player"]),
        "from_slot": plan["from_slot"],
        "to_slot": plan["to_slot"],
        "displaced_player": _roster_entry_dict(plan["displaced_player"]) if plan["displaced_player"] else None,
    }


@router.post("/team/lineup/preview-swap")
async def preview_lineup_swap(body: LineupSwapRequest, request: Request):
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    team_id, _, league_id = await _require_my_team(payload, active_season)

    pool = await get_pool()
    try:
        async with pool.acquire() as conn:
            await _forbid_in_best_ball(conn, league_id, "lineup")
            locked = await _locked_pro_teams_for_current_week(conn, active_season)
            plan = await lineup_engine.plan_swap(
                conn, active_season, team_id, body.sleeper_player_id_a, body.sleeper_player_id_b,
                locked_pro_teams=locked,
            )
    except LineupError as e:
        raise _map_lineup_error(e) from e

    return {
        "player_a": _roster_entry_dict(plan["player_a"]),
        "player_b": _roster_entry_dict(plan["player_b"]),
    }


@router.post("/team/lineup/move")
async def submit_lineup_move(body: LineupMoveRequest, request: Request):
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    team_id, _, league_id = await _require_my_team(payload, active_season)

    pool = await get_pool()
    try:
        async with pool.acquire() as conn:
            await _forbid_in_best_ball(conn, league_id, "lineup")
            locked = await _locked_pro_teams_for_current_week(conn, active_season)
            roster = await lineup_engine.move_player(
                conn, active_season, team_id, body.sleeper_player_id, body.to_slot,
                league_id=league_id, locked_pro_teams=locked,
            )
    except LineupError as e:
        raise _map_lineup_error(e) from e
    return {"roster": [_roster_entry_dict(e) for e in roster]}


@router.post("/team/lineup/swap")
async def submit_lineup_swap(body: LineupSwapRequest, request: Request):
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    team_id, _, league_id = await _require_my_team(payload, active_season)

    pool = await get_pool()
    try:
        async with pool.acquire() as conn:
            await _forbid_in_best_ball(conn, league_id, "lineup")
            locked = await _locked_pro_teams_for_current_week(conn, active_season)
            roster = await lineup_engine.swap_players(
                conn, active_season, team_id, body.sleeper_player_id_a, body.sleeper_player_id_b,
                locked_pro_teams=locked,
            )
    except LineupError as e:
        raise _map_lineup_error(e) from e
    return {"roster": [_roster_entry_dict(e) for e in roster]}


class DropPlayerRequest(BaseModel):
    sleeper_player_id: str


@router.post("/team/lineup/drop")
async def drop_player(body: DropPlayerRequest, request: Request):
    """Real write — sends a player back to free agency, no drop target
    (that's add_free_agent's job when the roster's already full). Starts
    this league's real 1-day waiver clock for the dropped player (see
    app/domain/waivers.py) — they aren't instantly re-addable by anyone,
    including this same team, until it clears or a claim resolves it."""
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    team_id, _, league_id = await _require_my_team(payload, active_season)

    pool = await get_pool()
    try:
        async with pool.acquire() as conn:
            await _forbid_in_best_ball(conn, league_id, "roster")
            roster = await lineup_engine.drop_player(
                conn, active_season, team_id, body.sleeper_player_id, league_id=league_id
            )
            await waivers.start_waiver_clock(conn, active_season, league_id, body.sleeper_player_id)
    except LineupError as e:
        raise _map_lineup_error(e) from e
    return {"roster": [_roster_entry_dict(e) for e in roster]}


class FreeAgentAddRequest(BaseModel):
    sleeper_player_id: str
    # Only required once a first attempt comes back roster_full — the
    # frontend then re-calls with this set once the visitor picks who
    # to drop.
    drop_sleeper_player_id: str | None = None


@router.post("/team/free-agents/add")
async def add_free_agent(body: FreeAgentAddRequest, request: Request):
    """Real write — no more PREVIEW ONLY. RosterFullError gets its own
    response shape (not the generic 400) — "needs a drop" is a real
    decision for the frontend to act on, not just an error to display."""
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    team_id, _, league_id = await _require_my_team(payload, active_season)

    pool = await get_pool()
    try:
        async with pool.acquire() as conn:
            # Real ask, 2026-09-13: once a free agent's own game has
            # kicked off this week, an instant add shouldn't be
            # possible anymore — they need a waiver claim like anyone
            # else on waivers, even though nobody ever actually dropped
            # them. Lazily starts their real waiver clock right now if
            # this is the first time anyone's touched them since
            # kickoff; a no-op if they're already on waivers for a
            # real reason (a genuine recent drop).
            await _forbid_in_best_ball(conn, league_id, "roster")
            await _forbid_in_offseason(conn, active_season, league_id)
            locked = await _waiver_locked_pro_teams(conn, active_season, league_id)
            await waivers.ensure_waiver_clock_if_game_locked(
                conn, active_season, league_id, body.sleeper_player_id, locked
            )
            try:
                result = await lineup_engine.add_free_agent(
                    conn, active_season, team_id, body.sleeper_player_id, body.drop_sleeper_player_id,
                    league_id=league_id,
                )
            except PlayerOnWaiversError as e:
                clears_at_map = await waivers.get_waiver_clears_at(
                    conn, active_season, league_id, [body.sleeper_player_id]
                )
                clears_at = clears_at_map.get(body.sleeper_player_id)
                return JSONResponse(
                    status_code=409,
                    content={
                        "error": "on_waivers",
                        "detail": str(e),
                        "clears_at": clears_at.isoformat() if clears_at else None,
                    },
                )
            if result["dropped_player"] is not None:
                await waivers.start_waiver_clock(
                    conn, active_season, league_id, result["dropped_player"]["sleeper_player_id"]
                )
    except RosterFullError as e:
        return JSONResponse(status_code=409, content={"error": "roster_full", "detail": str(e)})
    except LineupError as e:
        raise _map_lineup_error(e) from e

    return {
        "roster": [_roster_entry_dict(e) for e in result["roster"]],
        "dropped_player": _roster_entry_dict(result["dropped_player"]) if result["dropped_player"] else None,
    }


@router.get("/team/player-views/{view}")
async def my_player_views(view: str, request: Request, ids: str = ""):
    """The Views menu on the Available list and the Roster tab (see
    app/domain/player_views.py) — one view's columns for the given
    comma-separated sleeper_player_ids, scored under the caller's own
    league. Capped at 300 ids per call (a full free-agent page is well
    under that)."""
    if view not in player_views.VIEWS:
        raise HTTPException(status_code=404, detail="Unknown view")
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    player_ids = [i for i in ids.split(",") if i][:300]
    pool = await get_pool()
    async with pool.acquire() as conn:
        league_id = await require_active_league_id(conn, payload)
        # The My Team screen's views, so the same week as its lineup.
        week = await league_queries.get_lineup_week(conn, active_season) or 1
        try:
            result = await player_views.build_view(conn, view, player_ids, active_season, week, league_id)
        except httpx.HTTPError:
            raise HTTPException(status_code=502, detail="Player stats are temporarily unavailable")
    return {"view": view, "week": week, **result}


@router.get("/team/free-agents")
async def list_free_agents(
    request: Request, position: str | None = None, search: str | None = None, include_rostered: bool = False
):
    """The undrafted (season-wide) pool, same shape as /draft/pool minus
    the drafted flag — everyone on this list is by definition
    available.

    projected_points prefers a real, week-specific number from
    player_weekly_projections (harvested from ESPN's real box scores —
    see that table's own migration for its ~83% coverage caveat),
    falling back to players.projected_avg_points (ESPN's own per-game
    average, refreshed by app/domain/player_projections.py — see that
    module's docstring for the 2026-09 fix that made this reliable for
    real rostered/draftable players, D/ST included) for whichever
    players this week's harvest didn't cover — not the season-total
    projected_points column either way, since a per-week number is
    what's actually useful for "who should I add this week," matching
    the reference free-agent browse UI this was modeled on. score is
    this week's already-computed real result (app/domain/
    weekly_stats.py), null pre-kickoff same as My Team's own roster
    view. last_week_score is the prior week's already-final result
    (real ask, 2026-09-22: ESPN's own free-agent browse shows this and
    ours didn't) — always a completed week once current_week > 1, so
    no is_week_final gating needed the way the live current week's
    score would. next_opponent/game_time reuse _schedule_lookup below,
    the same real-scoreboard cross-reference GET /team already does.

    include_rostered (2026-10, with a search): rostered players match too,
    each with rostered_team_id/name/owner and is_mine, so a search finds
    anyone and the app can offer a trade for someone on another team."""
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))

    pool = await get_pool()
    async with pool.acquire() as conn:
        league_id = await require_active_league_id(conn, payload)
        current_week = await league_queries.get_cached_current_week(conn, active_season)
        last_week = current_week - 1 if current_week and current_week > 1 else None

        with_rostered = include_rostered and bool(search and search.strip())
        my_owner_id = await resolve_owner_id(conn, payload) if with_rostered else None
        query = """
            SELECT p.sleeper_player_id, p.full_name, p.position, p.pro_team, p.search_rank, p.injury_status,
                   p.espn_player_id,
                   CASE WHEN p.pro_team IN (SELECT tbw.pro_team FROM team_bye_weeks tbw WHERE tbw.season = $1 AND tbw.bye_week = $3) THEN 0 ELSE COALESCE(lpp.projected_points, pwp.projected_points, p.projected_avg_points) END AS projected_points,
                   p.pro_team IN (SELECT tbw.pro_team FROM team_bye_weeks tbw WHERE tbw.season = $1 AND tbw.bye_week = $3) AS on_bye,
                   pws.fantasy_points AS score,
                   pws_prev.fantasy_points AS last_week_score,
                   cr.team_id AS rostered_team_id, rt.team_name AS rostered_team_name,
                   ro.display_name AS rostered_owner_name, rt.owner_id AS rostered_owner_id
            FROM players p
            LEFT JOIN current_rosters cr
                ON cr.season = $1 AND cr.league_id = $2 AND cr.sleeper_player_id = p.sleeper_player_id
            LEFT JOIN teams_by_season rt ON rt.id = cr.team_id
            LEFT JOIN owners ro ON ro.owner_id = rt.owner_id
            LEFT JOIN player_week_stats pws
                ON pws.season = $1 AND pws.week = $3 AND pws.sleeper_player_id = p.sleeper_player_id
                AND pws.league_id = $2
            LEFT JOIN player_week_stats pws_prev
                ON pws_prev.season = $1 AND pws_prev.week = $4 AND pws_prev.sleeper_player_id = p.sleeper_player_id
                AND pws_prev.league_id = $2
            LEFT JOIN player_weekly_projections pwp
                ON pwp.season = $1 AND pwp.week = $3 AND pwp.sleeper_player_id = p.sleeper_player_id
            LEFT JOIN league_player_projections lpp
                ON lpp.league_id = $2 AND lpp.season = $1 AND lpp.week = $3 AND lpp.sleeper_player_id = p.sleeper_player_id
            WHERE (p.is_draftable OR (p.position = ANY($5::text[]) AND p.pro_team IS NOT NULL))
        """
        if not with_rostered:
            query += " AND cr.team_id IS NULL"
        # IDP leagues (2026-10) also pick up individual defenders.
        params: list = [active_season, league_id, current_week, last_week,
                        await league_format.extra_draftable_positions(conn, league_id)]
        if position:
            query += f" AND p.position = ANY(${len(params) + 1}::text[])"
            params.append(league_format.position_filter(position))
        if search:
            query += f" AND p.full_name ILIKE ${len(params) + 1}"
            params.append(f"%{search}%")
        query += (
            " ORDER BY CASE WHEN p.pro_team IN (SELECT tbw.pro_team FROM team_bye_weeks tbw WHERE tbw.season = $1 AND tbw.bye_week = $3) THEN 0 ELSE COALESCE(lpp.projected_points, pwp.projected_points, p.projected_avg_points) END DESC NULLS LAST, "
            "p.search_rank ASC NULLS LAST, p.full_name ASC"
        )

        rows = [dict(r) for r in await conn.fetch(query, *params)]
        for row in rows:
            row["headshot_url"] = headshot_url(row["sleeper_player_id"], row.pop("espn_player_id"), row["position"])
            owner_id = row.pop("rostered_owner_id")
            row["is_mine"] = row["rostered_team_id"] is not None and owner_id == my_owner_id

        # This league's real 1-day waiver period (app/domain/waivers.py)
        # — a row here means this "free agent" actually needs a waiver
        # claim, not an instant add; POST /team/free-agents/add rejects
        # those with PlayerOnWaiversError regardless of what this list
        # shows, this is purely so the browse UI can be honest up front.
        clears_at_by_player = await waivers.get_waiver_clears_at(
            conn, active_season, league_id, [r["sleeper_player_id"] for r in rows]
        )
        # Real ask, 2026-09-13: a free agent whose own game has already
        # kicked off this week is effectively on waivers too, even
        # though nobody has actually dropped them yet so no real
        # waiver_wire row exists — GET requests must stay side-effect
        # free (no lazily starting the real clock here, that only
        # happens on an actual add/claim attempt in
        # ensure_waiver_clock_if_game_locked), so this is a synthetic,
        # display-only flag derived straight from locked_pro_teams.
        # ESPN's "% Rost" and "+/-", across this app's leagues (2026-11-05).
        rates = await trending.roster_rates(conn, active_season, [r["sleeper_player_id"] for r in rows])
        for row in rows:
            rate = rates.get(row["sleeper_player_id"], {})
            row["rost_pct"] = rate.get("rost_pct")
            row["rost_change"] = rate.get("rost_change")

        locked_pro_teams = await _waiver_locked_pro_teams(conn, active_season, league_id)
        for row in rows:
            clears_at = clears_at_by_player.get(row["sleeper_player_id"])
            row["waiver_clears_at"] = clears_at.isoformat() if clears_at else None
            # No real waiver_wire row yet (nobody's actually dropped
            # them), but their game already started — an add attempt
            # would still be rejected, so tell the browse UI that up
            # front via a separate flag rather than faking a date here.
            row["game_locked"] = clears_at is None and row["pro_team"] in locked_pro_teams

        # Same "defense vs. position" matchup rank GET /team and the
        # matchup screen already surface — one bulk fetch, joined below
        # once next_opponent is resolved.
        rankings = (
            await position_rankings_queries.get_rankings(conn, active_season, current_week)
            if current_week is not None
            else {}
        )

    if current_week is not None:
        try:
            games = await get_week_scoreboard(current_week, active_season)
        except Exception:
            games = []  # a scoreboard fetch failure shouldn't break loading the free-agent list
        schedule = _schedule_lookup(games)
        for row in rows:
            info = schedule.get(row["pro_team"])
            if info:
                row.update(info)
            opponent_pro_team = row.get("opponent_pro_team")
            if opponent_pro_team and row["position"] in _POSITION_RANK_ELIGIBLE:
                row["opponent_position_rank"] = rankings.get((opponent_pro_team, row["position"]))

    return {"players": rows}


@router.get("/team/waivers")
async def list_my_waiver_claims(request: Request):
    """Every claim this team has ever submitted, most recent first —
    pending, successful, failed, and cancelled all included so a
    manager can see what happened to an old claim, not just what's
    still in flight."""
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    team_id, _, league_id = await _require_my_team(payload, active_season)

    pool = await get_pool()
    async with pool.acquire() as conn:
        claims = await waivers.list_claims_for_team(conn, active_season, league_id, team_id)
        waiver_rules = await get_waiver_settings(conn, league_id)
        faab_left = await waivers.faab_remaining(conn, active_season, league_id, team_id, waiver_rules)
        # Where this team sits in this week's waiver order ("Priority #4 of 12").
        priority = None
        current_week = await league_queries.get_cached_current_week(conn, active_season)
        if current_week is not None:
            order = await waivers.get_priority_order(conn, active_season, league_id, current_week)
            mine = next((r["priority"] for r in order if r["team_id"] == team_id), None)
            if mine is not None:
                priority = {"rank": mine, "of": len(order)}
    return {
        "claims": [
            {
                **c,
                "created_at": c["created_at"].isoformat(),
                "processed_at": c["processed_at"].isoformat() if c["processed_at"] else None,
                # When a pending claim's player clears ("Processes Wed, Oct 14").
                "clears_at": c["clears_at"].isoformat() if c["clears_at"] else None,
            }
            for c in claims
        ],
        # FAAB leagues only (guillotine): what's left to bid, of the budget.
        "faab": {"remaining": faab_left, "budget": waiver_rules["faab_budget"], "min_bid": waiver_rules["min_bid"]} if faab_left is not None else None,
        "priority": priority,
    }


class WaiverClaimRequest(BaseModel):
    add_sleeper_player_id: str
    drop_sleeper_player_id: str | None = None
    # FAAB leagues (guillotine, 2026-10) only; ignored elsewhere.
    bid_amount: int | None = None


@router.post("/team/waivers/claim")
async def submit_waiver_claim(body: WaiverClaimRequest, request: Request):
    """Real write — files a claim on a player currently within this
    league's 1-day waiver period. Resolved later by the daily scheduler
    job (app/scheduler.py's _run_waiver_processing_job), highest
    priority (this week's real inverse-standings order) wins."""
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    team_id, _, league_id = await _require_my_team(payload, active_season)

    pool = await get_pool()
    try:
        async with pool.acquire() as conn:
            # A player whose game just kicked off this week may never
            # have actually been dropped by anyone — submit_claim
            # requires a real waiver_wire row to exist first (that's
            # how it tells "really on waivers" from "just a normal free
            # agent"), so this has to run before it, same as the
            # free-agent-add route above.
            await _forbid_in_best_ball(conn, league_id, "roster")
            await _forbid_in_offseason(conn, active_season, league_id)
            locked = await _waiver_locked_pro_teams(conn, active_season, league_id)
            await waivers.ensure_waiver_clock_if_game_locked(
                conn, active_season, league_id, body.add_sleeper_player_id, locked
            )
            claim = await waivers.submit_claim(
                conn, active_season, league_id, team_id, body.add_sleeper_player_id, body.drop_sleeper_player_id,
                bid_amount=body.bid_amount,
            )
    except WaiverError as e:
        raise _map_waiver_error(e) from e
    except PlayerNotOnRosterError as e:
        raise _map_waiver_error(e) from e
    return {
        **claim,
        "created_at": claim["created_at"].isoformat(),
        "processed_at": claim["processed_at"].isoformat() if claim["processed_at"] else None,
    }


class ClaimOrderRequest(BaseModel):
    # Every pending claim's id, top first.
    claim_ids: list[int]


@router.put("/team/waivers/claims/order")
async def reorder_waiver_claims(body: ClaimOrderRequest, request: Request):
    """ESPN's Waiver Claims > Edit (2026-10-12): rank your own pending
    claims. When several clear in the same run, the first one you can
    win on your turn in the waiver order goes first."""
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    team_id, _, league_id = await _require_my_team(payload, active_season)

    pool = await get_pool()
    try:
        async with pool.acquire() as conn:
            await waivers.reorder_claims(conn, active_season, league_id, team_id, body.claim_ids)
    except WaiverError as e:
        raise _map_waiver_error(e) from e
    return {"claim_ids": body.claim_ids}


@router.post("/team/waivers/claim/{claim_id}/cancel")
async def cancel_waiver_claim(claim_id: int, request: Request):
    payload = _require_session(request)
    active_season = int(_require("ACTIVE_SEASON"))
    team_id, _, league_id = await _require_my_team(payload, active_season)

    pool = await get_pool()
    try:
        async with pool.acquire() as conn:
            await waivers.cancel_claim(conn, active_season, league_id, team_id, claim_id)
    except WaiverError as e:
        raise _map_waiver_error(e) from e
    return {"status": "cancelled"}
