"""
Commissioner-only endpoints. Every one of these is inherently tied to
League #1 specifically, not "whichever league the caller currently has
active" — ESPN sync, weekly compute, bye-week sync, and player-database
ingestion all only ever affect League #1's ESPN-synced data (the only
ESPN-connected league that exists — see TODO.md's PHASE 9 entry, Phase
6, "per-league ESPN connection," not built yet). A League #2
commissioner has no reason to be able to trigger these, so the check is
require_commissioner_of(DEFAULT_LEAGUE_ID) — deliberately not the
"active league" resolver every other commissioner-gated router uses.

This used to run on a shared-secret X-Admin-Token header as a stopgap
before Phase 5's real auth existed; Phase 5 landed and was confirmed
working end-to-end back on Aug 19, 2026, so this router migrated to
match everything else rather than staying on the old stopgap
indefinitely.
"""
import json
from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.analytics import taxonomy
from app.analytics.rate_limit import is_rate_limited
from app.auth.config import SessionConfig
from app.auth.league_context import require_commissioner_of, require_site_admin, resolve_owner_id
from app.auth.session import decode_session_token, get_session_token
from app.config import DEFAULT_LEAGUE_ID, _require
from app import ai_usage
from app.db import get_pool
from app.domain import chug_standing
from app.domain.bye_weeks import sync_bye_weeks
from app.domain.chug_deadline import week_deadline
from app.domain.playoff_exceptions import PlayoffError
from app.domain.playoffs import generate_playoff_bracket, resolve_ready_playoff_matchups
from app.domain.player_projections import sync_projected_points, sync_weekly_projections
from app.domain.waivers import process_expired_waivers
from app.domain.weekly_stats import compute_and_store_week
from app.domain.weekly_team_stats import compute_weekly_team_stats_for_single_week
from app.providers.espn.adapter import ESPNProvider
from app.providers.nfl_scoreboard import get_real_current_week, get_week_scoreboard
from app.providers.espn.config import ESPNConfig
from app.providers.sleeper.ingest import sync_players
from app.providers.sync import run_full_sync, run_live_sync
from app import monitoring
from app.notifications import admin_alerts, dispatcher, formatter, playoff_push
from app.queries import admin_recaps
from app.queries import (
    admin_analytics,
    admin_engagement,
    admin_inbox,
    admin_leagues,
    admin_monitoring,
    admin_overview,
    admin_system,
    admin_teams,
    admin_users,
)
from app.scheduler_status import record_job_run

router = APIRouter(prefix="/admin", tags=["admin"])


def _decode_session(token: str | None) -> dict | None:
    if not token:
        return None
    config = SessionConfig()
    return decode_session_token(config.session_secret, token)


def _require_session(request: Request) -> dict:
    payload = _decode_session(get_session_token(request))
    if payload is None:
        raise HTTPException(status_code=401, detail="Not signed in")
    return payload


@router.post("/sync")
async def trigger_sync(request: Request):
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_commissioner_of(conn, payload, DEFAULT_LEAGUE_ID)

    espn_config = ESPNConfig()
    provider = ESPNProvider(espn_config)
    results = await run_full_sync(
        provider, espn_config.league_start_season, espn_config.active_season
    )
    record_job_run("full_sync")
    return {"results": results}


@router.post("/sync/live")
async def trigger_live_sync(request: Request):
    """Manual trigger for the fast current-week-only sync (see
    app/providers/sync.py's run_live_sync) — same thing the scheduled
    live-sync job does, on demand. Ignores the game-window gate: if
    you're explicitly asking for it, run it."""
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_commissioner_of(conn, payload, DEFAULT_LEAGUE_ID)

    espn_config = ESPNConfig()
    provider = ESPNProvider(espn_config)
    season = espn_config.active_season
    week = await get_real_current_week()
    if week is None:
        raise HTTPException(status_code=409, detail="No real current NFL week right now (outside the regular season)")
    results = await run_live_sync(provider, season, week)
    record_job_run("live_sync")
    return {"season": season, "week": week, "results": results}


@router.post("/weekly-compute")
async def trigger_weekly_compute(request: Request, week: int | None = None):
    """Manual trigger for this app's own Phase D/F scoring compute
    (app/domain/weekly_stats.py's compute_and_store_week) — same thing
    the scheduled weekly-compute job does during a live game window,
    on demand and ignoring that gate, for testing without waiting on a
    real game. Defaults to the active season's current week (same
    source as /admin/sync/live); pass ?week=N to recompute a specific
    week instead."""
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_commissioner_of(conn, payload, DEFAULT_LEAGUE_ID)

    espn_config = ESPNConfig()
    season = espn_config.active_season
    if week is None:
        week = await get_real_current_week()
        if week is None:
            raise HTTPException(
                status_code=409, detail="No real current NFL week right now (outside the regular season)"
            )
    results = await compute_and_store_week(await get_pool(), season, week)
    record_job_run("weekly_compute")
    return {"season": season, "week": week, "results": results}


@router.post("/waivers/process")
async def trigger_waiver_processing(request: Request, week: int, league_id: int = DEFAULT_LEAGUE_ID):
    """Manual trigger for app/domain/waivers.py's process_expired_waivers
    — same thing the scheduled waiver-processing job does hourly, on
    demand, for testing (or an on-call commissioner) without waiting on
    the next tick. `week` sets which week's priority order applies —
    pass the real current NFL week unless deliberately testing a
    different one."""
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_commissioner_of(conn, payload, league_id)
        results = await process_expired_waivers(conn, int(_require("ACTIVE_SEASON")), league_id, week)
    record_job_run("waiver_processing")
    return {"week": week, "league_id": league_id, "results": results}


@router.post("/playoffs/generate")
async def trigger_playoff_bracket_generation(request: Request, league_id: int = DEFAULT_LEAGUE_ID):
    """Manual trigger for app/domain/playoffs.py's generate_playoff_bracket
    — the in-app replacement for what used to be an ESPN-synced
    playoff bracket. Call once, when the regular season is over and
    playoff_team_count/weeks_per_matchup (PUT /league/playoff-settings)
    are set the way this season actually needs. Real write; refuses to
    run twice for the same season (PlayoffAlreadyGeneratedError)."""
    payload = _require_session(request)
    pool = await get_pool()
    season = int(_require("ACTIVE_SEASON"))
    try:
        async with pool.acquire() as conn:
            await require_commissioner_of(conn, payload, league_id)
            bracket = await generate_playoff_bracket(conn, season, league_id)
    except PlayoffError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    return {"season": season, "league_id": league_id, "bracket": bracket}


@router.post("/playoffs/resolve")
async def trigger_playoff_resolution(request: Request, league_id: int = DEFAULT_LEAGUE_ID):
    """Manual trigger for app/domain/playoffs.py's
    resolve_ready_playoff_matchups — same check the scheduled weekly-
    compute job already runs automatically right after real scores land
    (app/scheduler.py's _run_weekly_compute_job), on demand. Idempotent:
    a bracket node that isn't ready yet, or is already resolved, is
    just skipped."""
    payload = _require_session(request)
    pool = await get_pool()
    season = int(_require("ACTIVE_SEASON"))
    async with pool.acquire() as conn:
        await require_commissioner_of(conn, payload, league_id)
        resolved = await resolve_ready_playoff_matchups(conn, season, league_id)
    return {"season": season, "league_id": league_id, "resolved": resolved}


@router.delete("/teams/{team_id}")
async def delete_team(team_id: int, request: Request):
    """Hard-deletes a teams_by_season row with zero linked data (see
    admin_teams.get_team_deletion_blockers) — the cleanup path for a
    real 2026-09 incident: an ESPN sync created a duplicate "JG
    Wentworth" team+owner (team_id 18991, owner display_name literally
    "JG Wentworth", no linked user, no roster, no schedule) alongside
    the real JG Wentworth team (team_id 3, owned by Bailey Hawn, with a
    full roster and a real season schedule) that happened to share the
    same team name. Deliberately NOT a general team-offboarding tool —
    a real team with any history should be reassigned instead (POST
    /leagues/{league_id}/teams/{team_id}/reassign), never deleted
    through this endpoint."""
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_commissioner_of(conn, payload, DEFAULT_LEAGUE_ID)
        result = await admin_teams.delete_team(conn, team_id)
    if result is False:
        raise HTTPException(status_code=404, detail="No team found")
    if isinstance(result, list):
        raise HTTPException(status_code=409, detail={"blockers": result})
    return {"team_id": team_id, "deleted": True}


@router.post("/weekly-team-stats")
async def trigger_weekly_team_stats(week: int, request: Request):
    """Manual trigger for just weekly_team_stats.py's
    compute_weekly_team_stats_for_single_week (power_rank, luck_score,
    chaos_score, team_points_projected, sos for one week) — deliberately
    narrower than /admin/sync/live, which also re-runs chug_debts/
    chug_standing_accrual for that week as a side effect (the exact
    cause of a real 2026-09 incident: re-running live-sync against a
    pre-kickoff week misread every honest 0-point starter as a chug-
    worthy zero — see chug_standing.py's undo_week). Real use case: a
    real roster change (trade, waiver, current_rosters edit) happened
    after the pipeline already ran for a week, and team_points_projected
    needs to reflect it without touching chug debt at all."""
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_commissioner_of(conn, payload, DEFAULT_LEAGUE_ID)

    season = ESPNConfig().active_season
    count = await compute_weekly_team_stats_for_single_week(pool, season, week)
    return {"season": season, "week": week, "teams_updated": count}


@router.post("/sync/bye-weeks")
async def trigger_bye_week_sync(request: Request):
    """Manual trigger for app/domain/bye_weeks.py's sync_bye_weeks —
    18 real scoreboard fetches (one per regular-season week) to derive
    every team's one bye week, cached in team_bye_weeks. Real NFL bye
    weeks are set once at schedule release and don't change mid-season,
    so this is commissioner-triggered (run once after the schedule is
    out, or if it's ever missed), not a continuous scheduler like the
    other sync jobs above."""
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_commissioner_of(conn, payload, DEFAULT_LEAGUE_ID)

        season = ESPNConfig().active_season
        count = await sync_bye_weeks(conn, season)
    return {"season": season, "teams_synced": count}


@router.post("/players/sync")
async def trigger_player_sync(request: Request):
    """Manual trigger for the Sleeper player-database ingestion (see
    app/providers/sleeper/ingest.py) — run this by hand right after it
    ships rather than waiting for the daily scheduled job's first tick,
    since the draft player pool depends on this table being populated.
    Not really League #1-specific (the players table is global), but
    still commissioner-gated the same way as everything else here
    rather than being the one open endpoint in this router."""
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_commissioner_of(conn, payload, DEFAULT_LEAGUE_ID)

    count = await sync_players(await get_pool())
    record_job_run("sleeper_player_sync")
    return {"players_upserted": count}


@router.post("/players/sync-projections")
async def trigger_projected_points_sync(request: Request):
    """Manual trigger for the bulk ESPN projected-points sync (see
    app/domain/player_projections.py) — run this by hand right after it
    ships rather than waiting for the daily scheduled job's first tick,
    same reasoning as /players/sync above. Not League #1-specific
    either (players is a global table), commissioner-gated the same way
    as everything else in this router."""
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_commissioner_of(conn, payload, DEFAULT_LEAGUE_ID)
        results = await sync_projected_points(conn)
        results["weekly"] = await sync_weekly_projections(conn)
    record_job_run("projected_points_sync")
    return results


@router.post("/projections/run")
async def trigger_projection_engine(request: Request, week: int | None = None, rest_of_season: bool = False):
    """Runs the projection engine (app/domain/projections/engine.py) now,
    for this NFL week or `week` — the same run the scheduled job does.
    Site admin only: it rewrites every league's projections."""
    from app.domain.projections import engine as projection_engine
    from app.providers.nfl_scoreboard import get_real_current_week

    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
    week = week or await get_real_current_week()
    if week is None:
        raise HTTPException(status_code=400, detail="No NFL regular-season week right now")
    results = await projection_engine.run_week(pool, int(_require("ACTIVE_SEASON")), week, rest_of_season=rest_of_season)
    record_job_run("projection_engine")
    return {"week": week, **results}


@router.post("/history/import")
async def trigger_history_import(request: Request, league_id: int):
    """Imports a league's drafts and roster moves from ESPN or Sleeper
    (app/domain/league_history.py) — every season it can, replacing what
    an earlier import wrote. Site admin only."""
    from app.domain import league_history

    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        results = await league_history.import_league_history(conn, league_id)
    record_job_run("history_import")
    return {"league_id": league_id, "seasons": results}


@router.get("/projections/accuracy")
async def projection_accuracy(request: Request):
    """Each source's graded misses this season, by position (accuracy.py)."""
    payload = _require_session(request)
    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        rows = await conn.fetch(
            """
            SELECT source, position, SUM(players) AS players,
                   ROUND(SUM(mae * players) / NULLIF(SUM(players), 0), 2) AS mae,
                   ROUND(SUM(bias * players) / NULLIF(SUM(players), 0), 2) AS bias,
                   COUNT(DISTINCT week) AS weeks
            FROM projection_accuracy WHERE season = $1
            GROUP BY source, position ORDER BY position, mae
            """,
            season,
        )
    return {"season": season, "rows": [dict(r) for r in rows]}


# ---- Admin dashboard / product intelligence (2026-09) — site-owner-only
# visibility into who's using The Weekend and how. Gated by
# require_site_admin (app/auth/league_context.py), NOT the sync
# endpoints' own require_commissioner_of(DEFAULT_LEAGUE_ID) above —
# is_site_admin is a strict superset (League #1 commissioner still
# qualifies) but also grantable independently via users.is_admin, so
# the real owner can hand someone dashboard access (PATCH
# /admin/users/{user_id}/admin below) without also handing them full
# League #1 commissioner power (which the sync endpoints above still
# require on their own — a deliberately bigger, separate grant). POST
# /track itself is open to any signed-in owner (it only ever writes an
# event tagged with THEIR OWN owner_id, server-derived from the session
# — never a client-supplied one — and never reads anything back). See
# ADMIN_SECURITY.md and ANALYTICS_EVENTS.md at the repo root for the
# full design.


def _clamp_days(days: int) -> int:
    return max(1, min(days, 365))


@router.get("/online")
async def get_online_owners(request: Request):
    """Username only, nothing else — who currently has the app open
    (any page, not just chat — see app/chat/manager.py's
    connected_owner_ids docstring for why this in-process registry is
    the real "who's using the app" signal)."""
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        owners = await admin_analytics.list_online_owners(conn)
    return {"owners": owners}


class TrackEventRequest(BaseModel):
    session_id: str = Field(min_length=1, max_length=100)
    event_name: str = Field(min_length=1, max_length=100)
    event_type: str
    route: str | None = None
    league_id: int | None = None
    metadata: dict = Field(default_factory=dict)
    device_type: str | None = None
    platform: str | None = None


@router.post("/track")
async def track_event(body: TrackEventRequest, request: Request):
    """Fire-and-forget event log — called from frontend/src/lib/
    analyticsEvents.ts's trackEvent() on every route change and every
    curated feature interaction. No admin gate: every signed-in owner
    can log their OWN event; only the aggregate reads below are
    admin-only. A no-op (not an error) for a session with no owner_id
    yet (signed up, hasn't joined a league) — an anonymous row would
    defeat the point of this table (see its own migration docstring).
    event_name/event_type/metadata are validated against
    app/analytics/taxonomy.py's fixed taxonomy — an unknown event name
    or a metadata key that taxonomy hasn't allowlisted for that event
    is rejected outright, not silently accepted (see taxonomy.py's own
    docstring for why)."""
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        owner_id = await resolve_owner_id(conn, payload)
        if owner_id is None:
            return {"ok": True}
        if is_rate_limited(owner_id):
            raise HTTPException(status_code=429, detail="Too many events — try again shortly")

        error = taxonomy.validate_event(body.event_name, body.event_type, body.metadata, body.device_type, body.platform)
        if error:
            raise HTTPException(status_code=400, detail=error)

        route = body.route.strip()[: taxonomy.MAX_ROUTE_LENGTH] if body.route else None

        # A page_view with no route at all is only meaningful for a
        # genuinely native screen that has nothing to auto-classify a
        # NAV_EVENT_NAMES name from (see taxonomy.py's SCREEN_NAMES) —
        # require an explicit native platform and a real screen name in
        # that case, rather than silently accepting an ambiguous
        # route=null page_view from any client. Every existing web
        # call site always sends a real route, so this never affects
        # today's traffic.
        if body.event_type == "page_view" and route is None:
            if body.platform not in taxonomy.NATIVE_PLATFORMS:
                raise HTTPException(
                    status_code=400, detail="platform must be ios or android for a page_view with no route"
                )
            if body.event_name not in taxonomy.SCREEN_NAMES:
                raise HTTPException(status_code=400, detail="unknown screen name")
        await admin_analytics.record_event(
            conn, owner_id, body.session_id, body.event_name, body.event_type, route,
            body.league_id, body.metadata, body.device_type, body.platform,
        )
    if body.event_name == taxonomy.CRASH_EVENT_NAME and not monitoring.is_test_request(request):
        _alert_crash_in_background(owner_id, route, body.metadata)
    return {"ok": True}


def _alert_crash_in_background(owner_id: int, route: str | None, metadata: dict) -> None:
    async def run():
        pool = await get_pool()
        async with pool.acquire() as conn:
            await admin_alerts.maybe_alert_crash(conn, owner_id, route, metadata)

    monitoring.run_in_background(run())


class ClientErrorRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    stack: str | None = Field(default=None, max_length=20000)
    route: str | None = Field(default=None, max_length=500)
    platform: str | None = Field(default=None, max_length=20)
    os: str | None = Field(default=None, max_length=40)
    screen: str | None = Field(default=None, max_length=40)


@router.post("/client-error")
async def report_client_error(body: ClientErrorRequest, request: Request):
    """JavaScript errors from users' browsers and phones (frontend/src/
    lib/errorReporter.ts), for Admin > Errors. Open to signed-out
    visitors too — the sign-in and landing pages break as well — so it
    has its own per-IP cap (monitoring.client_error_rate_limited) and
    never trusts the body for identity: owner/user come from the
    session, if there is one."""
    ip = monitoring.client_ip(request) or "unknown"
    if monitoring.client_error_rate_limited(ip):
        raise HTTPException(status_code=429, detail="Too many error reports")
    payload = _decode_session(get_session_token(request))
    user_id = payload.get("user_id") if payload and "purpose" not in payload else None
    pool = await get_pool()
    async with pool.acquire() as conn:
        owner_id = await resolve_owner_id(conn, payload) if user_id else None
        fp = await monitoring.insert_error(
            conn, source="client", message=body.message, stack=body.stack, route=body.route,
            owner_id=owner_id, user_id=user_id, platform=body.platform, os=body.os, screen=body.screen,
        )

    async def alert():
        async with pool.acquire() as conn:
            await admin_alerts.maybe_alert_error(conn, fp)

    if not monitoring.is_test_request(request):
        monitoring.run_in_background(alert())
    return {"ok": True}


@router.get("/overview")
async def get_overview(request: Request, days: int = 7):
    payload = _require_session(request)
    days = _clamp_days(days)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        kpis = await admin_overview.get_overview(conn, days)
        online = await admin_analytics.list_online_owners(conn)
    return {**kpis, "online_now": len(online)}


@router.get("/navigation")
async def get_navigation_heatmap(request: Request, days: int = 30):
    payload = _require_session(request)
    days = _clamp_days(days)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        heatmap = await admin_analytics.get_navigation_heatmap(conn, days)
    return heatmap


@router.get("/features")
async def get_feature_usage(request: Request, days: int = 30):
    payload = _require_session(request)
    days = _clamp_days(days)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        features = await admin_analytics.get_feature_usage(conn, days)
    return {"window_days": days, "features": features}


@router.get("/taps")
async def get_tap_usage(request: Request, days: int = 30):
    """What members tap, and who taps what (taxonomy.py's "tap" event)."""
    payload = _require_session(request)
    days = _clamp_days(days)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        return await admin_analytics.get_tap_usage(conn, days)


@router.get("/crashes")
async def get_crash_reports(request: Request, days: int = 30):
    """App crashes reported by frontend/src/lib/crashReporter.ts — see
    taxonomy.CRASH_EVENT_NAME for what counts as one."""
    payload = _require_session(request)
    days = _clamp_days(days)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        return await admin_analytics.get_crash_reports(conn, days)


@router.get("/errors")
async def get_errors(request: Request, days: int = 7):
    payload = _require_session(request)
    days = _clamp_days(days)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        return await admin_monitoring.get_errors(conn, days)


@router.get("/errors/{fingerprint}")
async def get_error_detail(fingerprint: str, request: Request):
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        detail = await admin_monitoring.get_error_detail(conn, fingerprint[:32])
    if detail is None:
        raise HTTPException(status_code=404, detail="No such error")
    return detail


@router.get("/security")
async def get_security(request: Request, days: int = 7):
    payload = _require_session(request)
    days = _clamp_days(days)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        return await admin_monitoring.get_security(conn, days)


@router.get("/audit")
async def get_audit_log(request: Request, limit: int = 50, offset: int = 0):
    payload = _require_session(request)
    limit = max(1, min(limit, 200))
    offset = max(0, offset)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        return await admin_monitoring.get_audit_log(conn, limit, offset)


@router.get("/badges")
async def get_badges(request: Request):
    """Last-24-hour counts behind the admin nav's attention dots."""
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        return await admin_monitoring.get_badges(conn)


@router.get("/engagement")
async def get_engagement(request: Request, days: int = 30):
    payload = _require_session(request)
    days = _clamp_days(days)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        return await admin_engagement.get_engagement(conn, days)


@router.get("/live")
async def get_live(request: Request):
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        return await admin_engagement.get_live(conn)


@router.get("/recaps")
async def get_recaps(request: Request, league_id: int = DEFAULT_LEAGUE_ID, season: int | None = None):
    """Admin > Recaps: each week's recap release, push reach and readers
    (app/queries/admin_recaps.py)."""
    payload = _require_session(request)
    season = season or int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        return await admin_recaps.get_recap_stats(conn, league_id, season)


@router.get("/ai-usage")
async def get_ai_usage(request: Request, days: int = 7):
    """Admin > AI Costs: what the write-ups, roasts, hype grades and bet
    slip reads cost over the last `days` (app/ai_usage.py)."""
    payload = _require_session(request)
    days = max(1, min(days, 365))
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        return await ai_usage.report(conn, days)


@router.get("/paths")
async def get_paths(request: Request, days: int = 30):
    payload = _require_session(request)
    days = _clamp_days(days)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        return await admin_engagement.get_paths(conn, days)


@router.get("/timeseries")
async def get_timeseries(request: Request, days: int = 30):
    """Daily signups/events/active-owners for the Overview page's
    Activity Over Time chart — see admin_overview.get_timeseries's own
    docstring on why this is real infrastructure with genuinely sparse
    early data, not a fabricated trend line."""
    payload = _require_session(request)
    days = _clamp_days(days)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        series = await admin_overview.get_timeseries(conn, days)
    return {"window_days": days, "days": series}


@router.get("/activity")
async def get_recent_activity(request: Request, limit: int = 15):
    payload = _require_session(request)
    limit = max(1, min(limit, 50))
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        activity = await admin_overview.get_recent_activity(conn, limit)
    return {"activity": activity}


@router.get("/alerts")
async def get_alerts(request: Request):
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        alerts = await admin_overview.get_alerts(conn)
    return {"alerts": alerts}


@router.get("/system-health")
async def get_system_health(request: Request):
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        health = await admin_system.get_system_health(conn, pool)
    return health


@router.get("/users")
async def list_users(request: Request, search: str | None = None, status: str = "all", limit: int = 50, offset: int = 0):
    payload = _require_session(request)
    if status not in admin_users.STATUS_FILTERS:
        raise HTTPException(status_code=400, detail=f"status must be one of {sorted(admin_users.STATUS_FILTERS)}")
    limit = max(1, min(limit, 200))
    offset = max(0, offset)
    search = search.strip()[:100] if search else None
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        result = await admin_users.list_users(conn, search, status, limit, offset)
    return result


@router.get("/users/{user_id}")
async def get_user_detail(user_id: int, request: Request):
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        user = await admin_users.get_user_detail(conn, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="No user found")
    return user


class SetIsAdminRequest(BaseModel):
    is_admin: bool


@router.patch("/users/{user_id}/admin")
async def set_user_is_admin(user_id: int, body: SetIsAdminRequest, request: Request):
    """Grants or revokes admin-dashboard access independent of league
    role (see app/auth/league_context.py's is_site_admin) — the real
    owner's way to hand someone (e.g. a second commissioner) dashboard
    access without also handing them full League #1 commissioner
    power. Can't target your own row, same "the only way to lose it is
    someone ELSE doing it to you" safety as PATCH /leagues/{id}/members/
    {user_id} — a real risk here specifically, since revoking your own
    admin access through this endpoint could otherwise lock you out of
    the very screen you'd need to undo it from (unless you're also
    League #1's commissioner, which not every admin necessarily is)."""
    payload = _require_session(request)
    if user_id == payload["user_id"]:
        raise HTTPException(status_code=400, detail="Use another admin's account to change your own access")
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        user = await admin_users.set_is_admin(conn, user_id, body.is_admin)
    if user is None:
        raise HTTPException(status_code=404, detail="No user found")
    # The audit log (app/monitoring.py) only sees the URL, which is the
    # same for granting and revoking.
    request.state.audit_detail = "granted" if body.is_admin else "revoked"
    return user


@router.delete("/users/{user_id}")
async def delete_user(user_id: int, request: Request):
    """Hard-deletes an account with zero linked data (see
    admin_users.get_deletion_blockers) — the cleanup path for
    abandoned/duplicate signups (a stray OAuth retry, a mistyped-email
    account) that never became a real league member. Refuses with the
    specific reasons the moment there's any real history at stake —
    deliberately NOT a general account-offboarding tool; an account
    with real data should be unlinked/deactivated by hand, not deleted
    through this endpoint. Same "can't target your own row" guard as
    PATCH .../admin above, for the same reason."""
    payload = _require_session(request)
    if user_id == payload["user_id"]:
        raise HTTPException(status_code=400, detail="Can't delete your own account")
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        result = await admin_users.delete_user(conn, user_id)
    if result is False:
        raise HTTPException(status_code=404, detail="No user found")
    if result is not True:
        raise HTTPException(status_code=409, detail={"blockers": result})
    return {"deleted": True, "user_id": user_id}


@router.get("/leagues")
async def list_leagues(request: Request, days: int = 7):
    payload = _require_session(request)
    days = _clamp_days(days)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        leagues = await admin_leagues.list_leagues(conn, days)
    return {"window_days": days, "leagues": leagues}


@router.get("/leagues/{league_id}")
async def get_league_detail(league_id: int, request: Request, days: int = 7):
    payload = _require_session(request)
    days = _clamp_days(days)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        league = await admin_leagues.get_league_detail(conn, league_id, days)
    if league is None:
        raise HTTPException(status_code=404, detail="No league found")
    return league


# ---- Admin inbox (2026-10-28): what needs a person, with claiming so two
# admins don't both chase the same thing (app/queries/admin_inbox.py).


class InboxItemRequest(BaseModel):
    kind: str
    ref: str = Field(min_length=1, max_length=200)


class InboxDoneRequest(InboxItemRequest):
    done: bool = True


def _check_kind(kind: str) -> None:
    if kind not in admin_inbox.KINDS:
        raise HTTPException(status_code=400, detail=f"kind must be one of {list(admin_inbox.KINDS)}")


@router.get("/inbox")
async def get_inbox(request: Request):
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        items = await admin_inbox.get_inbox(conn)
    return {"me": payload["user_id"], "items": items}


@router.post("/inbox/claim")
async def claim_inbox_item(body: InboxItemRequest, request: Request):
    payload = _require_session(request)
    _check_kind(body.kind)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        await admin_inbox.claim(conn, body.kind, body.ref, payload["user_id"])
    return {"ok": True}


@router.post("/inbox/unclaim")
async def unclaim_inbox_item(body: InboxItemRequest, request: Request):
    payload = _require_session(request)
    _check_kind(body.kind)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        await admin_inbox.claim(conn, body.kind, body.ref, None)
    return {"ok": True}


@router.post("/inbox/done")
async def mark_inbox_item_done(body: InboxDoneRequest, request: Request):
    payload = _require_session(request)
    _check_kind(body.kind)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        await admin_inbox.set_done(conn, body.kind, body.ref, payload["user_id"], body.done)
    return {"ok": True}


class CorrectionRequest(BaseModel):
    type: str = Field(min_length=1)
    title_contains: str = Field(min_length=1)
    title: str = Field(min_length=1, max_length=120)
    body: str = Field(min_length=1, max_length=300)
    since_hours: int = Field(default=12, ge=1, le=72)
    dry_run: bool = True


@router.post("/notifications/correct")
async def correct_notifications(request: Request, body: CorrectionRequest):
    """A push that went out wrong (2026-11-08: "Breece Hall is INACTIVE",
    from ESPN's placeholder roster): everyone whose inbox got it gets the
    correction under the same tag, so it replaces the wrong one. Dry run
    by default, which only lists who would get it."""
    payload = _require_session(request)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        rows = await conn.fetch(
            """
            SELECT DISTINCT ON (owner_id, tag) owner_id, tag, title, url, data
            FROM notifications
            WHERE type = $1 AND title ILIKE '%' || $2 || '%' AND owner_id IS NOT NULL
              AND created_at > now() - make_interval(hours => $3)
            ORDER BY owner_id, tag, created_at DESC
            """,
            body.type, body.title_contains, body.since_hours,
        )
        sent = 0
        if not body.dry_run:
            for r in rows:
                data = json.loads(r["data"]) if isinstance(r["data"], str) else (r["data"] or {})
                push = formatter.correction(body.title, body.body, r["url"], body.type, r["tag"])
                sent += await dispatcher.send_to_owner(conn, r["owner_id"], dispatcher.in_league(push, data.get("league_id")))
    return {
        "dry_run": body.dry_run,
        "recipients": [{"owner_id": r["owner_id"], "was": r["title"]} for r in rows],
        "devices_reached": sent,
    }


class PlayoffScenariosPushRequest(BaseModel):
    league_ids: list[int] | None = None
    dry_run: bool = True


@router.post("/notifications/playoff-scenarios")
async def push_playoff_scenarios(request: Request, body: PlayoffScenariosPushRequest):
    """The playoff push (app/notifications/playoff_push.py): every team's
    owner gets a line for where they stand, opening the league's full
    Playoff Picture. Every league with scenarios, or just `league_ids`.
    Dry run by default: lists each recipient and the push they'd get."""
    payload = _require_session(request)
    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
        return await playoff_push.send(conn, season, body.league_ids, body.dry_run)


class ReopenDeadlineRequest(BaseModel):
    week: int = Field(ge=1, le=22)
    dry_run: bool = True


@router.post("/chug/reopen-deadline")
async def reopen_chug_deadline(request: Request, body: ReopenDeadlineRequest):
    """A chug deadline settled early (2026-11-08: Week 9's, the Tuesday
    after Week 8's Monday night) is undone in every chug league, so its
    real Monday night kickoff settles it. Refused once that kickoff has
    passed. Dry run by default: lists each settlement and when it ran."""
    payload = _require_session(request)
    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        await require_site_admin(conn, payload)
    deadline = week_deadline(await get_week_scoreboard(week=body.week, year=season))
    if deadline is None:
        raise HTTPException(status_code=400, detail=f"No games found for week {body.week}")
    if datetime.now(timezone.utc) >= deadline:
        raise HTTPException(status_code=409, detail=f"Week {body.week}'s deadline ({deadline.isoformat()}) has passed")
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT s.league_id, s.owner_id, o.display_name, s.action, s.owed_before, s.owed_after, s.settled_at
            FROM chug_deadline_settlements s JOIN owners o ON o.owner_id = s.owner_id
            WHERE s.season = $1 AND s.week = $2 ORDER BY s.league_id, s.settled_at
            """,
            season, body.week,
        )
        if not body.dry_run:
            async with conn.transaction():
                for league_id in sorted({r["league_id"] for r in rows}):
                    await chug_standing.reopen_deadline(conn, season, body.week, league_id)
    return {
        "dry_run": body.dry_run,
        "deadline": deadline.isoformat(),
        "settlements": [{**dict(r), "settled_at": r["settled_at"].isoformat() if r["settled_at"] else None} for r in rows],
    }
