"""
Three independent scheduled jobs, all off by default so running the
backend locally doesn't silently start hitting ESPN/a live-game
provider and writing to whatever DATABASE_URL happens to be configured:

- Full sync (ENABLE_ESPN_SYNC_SCHEDULER): the complete historical scan,
  replaces Fantasy_Helper's in-process discord.ext.tasks loop (see
  ARCHITECTURE.md). Meant for a slow cadence (default: daily). Also
  starts a second job on the same flag/interval — the bulk ESPN
  projected-points sync for the draft pool (app/domain/
  player_projections.py) — since it's the same kind of slow-changing
  seasonal ESPN data this flag already exists for, not a reason to
  invent a second flag.
- Live sync (ENABLE_LIVE_SYNC_SCHEDULER): re-syncs just the current
  week's matchups/rosters + boom/bust, fast enough to poll frequently
  during live games. Gated to whether a real NFL game is actually live
  right now (app/providers/nfl_scoreboard.py's is_nfl_game_live, backed
  by ESPN's own public scoreboard) so the *private, unofficial* fantasy
  API isn't polled around the clock for no reason — a deliberate
  decision, not an oversight (discussed with the project owner Aug 19
  2026). This replaced a day-of-week/hour heuristic (app/game_windows.py,
  removed Aug 20 2026) that could both miss a real game outside its
  fixed windows and false-positive on an empty evening inside them —
  see TODO.md. The public scoreboard check itself runs every tick
  regardless of day/time; it's a lightweight, unauthenticated, already
  widely-used-elsewhere endpoint, unlike the fantasy API this gate
  protects.
- Week settlement (ENABLE_WEEK_SETTLEMENT_SCHEDULER, 2026-09): the one
  job in this file that runs regardless of is_nfl_game_live — every
  other week-scoped job here goes completely dark the instant the last
  live game of the week ends, leaving chug debts, the chug countdown,
  the weekly recap's own eligibility, AND weekly_team_stats (power_
  rank/luck_score/chaos_score/sos — added 2026-09-17, real report:
  Standings' #N badge and Game of the Week never appeared for a real,
  fully-final week 1) all depending on the once-daily full sync to
  eventually catch up (previously up to 24h, at an unpredictable
  time). Polls the same free, public NFL scoreboard call every few
  minutes all week, checking the CACHED current week's own real game
  data directly rather than waiting on ESPN's own separate week.number
  counter to roll over (real report, same day: that counter can lag
  real completion by a long stretch) — the real settlement work (chug
  debts, the Monday-deadline doubling, weekly_team_stats, and auto-
  generating the now-eligible weekly recap) only actually fires once
  per real week rollover, and this job then advances league_state.
  current_week itself — see _run_week_settlement_job's
  own docstring.
- Gamecast (ENABLE_GAMECAST_SCHEDULER): polls the configured live-NFL-
  game provider (Sportradar, or the mock simulation — see app/gamecast/
  providers/__init__.py) for every currently-subscribed game, updates
  the in-memory live-game cache, and pushes the result over WebSocket
  to anyone watching. Same is_nfl_game_live gate as live sync, plus its
  own inner check — only games someone's actually connected to
  (GamecastConnectionManager.live_game_ids()) get polled, not the
  provider's entire live slate, so an idle Gamecast feature with zero
  viewers costs nothing beyond the one lightweight scoreboard check
  every tick.
- Watch Party (ENABLE_WATCH_PARTY_SCHEDULER): a sibling of Gamecast
  above, not a shared job — pushes the "fantasy digest" (close/live
  league matchups, see app/domain/watch_party.py) to everyone connected
  to a Watch Party room's WebSocket. Same is_nfl_game_live gate plus its
  own "only rooms someone's actually in" check
  (WatchPartyConnectionManager.live_room_ids()). Runs on its own, more
  relaxed default interval than Gamecast's 4s — real fantasy scores only
  change as fast as live sync itself runs (60s default), so polling
  faster than that would just recompute identical numbers.
- Sleeper player sync (ENABLE_SLEEPER_PLAYER_SYNC_SCHEDULER): refreshes
  the `players` table from Sleeper's free player API four times a day,
  at 8 AM, noon, 4 PM and 7 PM Central (cron times, so deploys don't
  reset them). Sleeper's docs ask for at most one pull a day; the
  commissioner chose four (2026-11-10) so a traded or signed player's
  new team shows within hours. Don't go past that (see app/providers/
  sleeper/client.py). Injury statuses move faster than this, from the
  injury watch below. There's also a manual POST /admin/players/sync trigger
  for the first-ever ingestion so it doesn't have to wait on a cron
  tick.
- ADP snapshots (ENABLE_ADP_SNAPSHOT_SCHEDULER, 2026-10-27): once a day
  at 6:00 AM Central, July 15 - September 15 only, saves Fantasy
  Football Calculator's ADP for every format a league here uses (see
  app/domain/adp.py — the feed only shows its latest window, so a
  preseason's ADP has to be saved while it's live). The feed refreshes
  once a day, so more often would only repeat the same copy.
- Draft clock (ENABLE_DRAFT_CLOCK_SCHEDULER): every tick, autopicks any
  team whose pick_time_limit has expired with no pick made and
  broadcasts the result over the draft WebSocket (app/draft/manager.py).
  A tight 2-second interval, not 60s/24h like the sync jobs above — a
  countdown clock hitting zero needs to feel immediate during a live
  draft. This must be turned on in production well before the real
  draft date; it defaults off like everything else here. Same flag also
  starts draft-starting-soon reminders and draft auto-start (below) —
  all three are "is the draft system live" concerns, not worth separate
  env vars.
- Draft auto-start (same ENABLE_DRAFT_CLOCK_SCHEDULER flag, 2026-09):
  flips a draft from 'not_started' to 'in_progress' on its own once the
  real clock reaches draft_config.scheduled_start — the "pre-draft room"
  feature's server-authoritative live transition, so the room goes live
  on time even if the commissioner never clicks "Start Draft" manually.
  Same 2-second tick as the pick clock, for the same "should feel
  immediate" reason. Relies on start_draft()'s own guard against being
  called twice (app/domain/draft_engine.py) so this can never race a
  commissioner's own manual start into rewinding the draft.
- Draft room open (same ENABLE_DRAFT_CLOCK_SCHEDULER flag, 2026-09):
  every 60 seconds, pushes every real drafting owner once, the moment
  the pre-draft room opens (scheduled_start minus the room's own
  1-hour window). draft_config.room_opened_notified_at is the
  idempotency flag, same pattern as starting_soon_notified_at.
- Keeper auto-lock (ENABLE_KEEPER_LOCK_SCHEDULER): every 60 seconds,
  locks any league's keeper selections (league_keeper_rules.locked_at,
  same as a commissioner's manual "Lock keepers" click) once that
  league's own real draft is within 1 hour of its scheduled_start —
  previously manual-only. Same "must be turned on before the real
  draft date" note as the draft clock above.
- Keeper deadline warning (same ENABLE_KEEPER_LOCK_SCHEDULER flag,
  2026-09): every 60 seconds, pushes every real drafting owner once,
  ~30 minutes before their league's keeper selection deadline.
  league_keeper_rules.deadline_warning_notified_at is the idempotency
  flag, same pattern as room_opened_notified_at above.
- Weekly compute (ENABLE_WEEKLY_COMPUTE_SCHEDULER): this app's own
  Phase D/F scoring — app/domain/weekly_stats.py's
  compute_and_store_week() — recomputing every rostered player's real
  fantasy points and every matchup's score for the active week. Same
  is_nfl_game_live gate as live sync (no point recomputing points
  between games), same reasoning for why: cheap enough to poll
  during live games but real work, not run around the clock for no
  reason. Independent of ENABLE_LIVE_SYNC_SCHEDULER — that job still
  refreshes ESPN's own schedule/pairing data (matchups.sync_matchups,
  rosters snapshot); this one is what actually turns raw NFL stats
  into this league's fantasy points now that scoring is computed
  in-app instead of copied from ESPN. There's also a manual
  POST /admin/weekly-compute trigger, matching /admin/sync/live's
  pattern, for testing without waiting on a live game. Immediately
  after each real compute, also checks app/domain/playoffs.py's
  resolve_ready_playoff_matchups (best-effort, same flag) — the
  natural moment to see whether a just-scored week completes some
  playoff bracket node, now that the bracket itself is generated
  in-app (app/domain/playoffs.py) instead of read from ESPN.
- Waiver processing (ENABLE_WAIVER_PROCESSING_SCHEDULER): resolves this
  league's real 1-day waiver period (app/domain/waivers.py, matching
  the commissioner's actual ESPN settings — priority-order waivers,
  not FAAB, resetting each week to inverse standings) — every player
  whose waiver_wire clock has run out gets its pending claims processed
  and leaves the wire either way, whether a claim won or there were
  none at all. Runs hourly by default (WAIVER_PROCESSING_INTERVAL_
  SECONDS), not once daily like a real platform's overnight batch —
  keeps an actual drop-to-clear gap close to the real "1 Day" setting
  regardless of what time of day the drop happened, rather than adding
  up to 24h of extra delay waiting for one fixed nightly slot. Loops
  over every league with an expired waiver_wire row, same "not just
  League #1" shape as the keeper/draft-clock jobs above.
- Projection engine (ENABLE_PROJECTION_ENGINE_SCHEDULER, 2026-11-05):
  this app's own projections (app/domain/projections/) — history,
  Vegas lines, the three sources' stat lines and every league's own
  points — at 6 AM and noon Central daily, plus after each inactives
  window (Sunday 10:45 AM, 2:05 PM and 6 PM; Thursday and Monday 6 PM)
  with live injury statuses. Teams already playing keep their pregame
  numbers. Grades the week before on each run.
- Survivor pools (ENABLE_SURVIVOR_SCHEDULER, 2026-11-07): every 5
  minutes grades survivor picks whose games are final, makes missed
  picks (the biggest favorite left, just before the Sunday 1 PM games)
  or scores them as losses once the week is over, and sends "make your
  pick" pushes 3 hours before the week's first kickoff and 2 before the
  Sunday deadline (app/domain/survivor.py).
- Injury alerts (ENABLE_INJURY_ALERTS_SCHEDULER, 2026-09-27): checks
  ESPN's injuries feed every 15 minutes (INJURY_WATCH_EVERY_MINUTES;
  every 2 hours until 2026-11-10) and pushes status changes and news
  for rostered players (app/notifications/injury_events.py). It also
  writes each player's designation onto players.injury_status, so the
  app shows a new Questionable or Out within minutes instead of at the
  next Sleeper pull. A cron schedule, not interval(), for the same
  deploy-reset reason as the Sleeper sync. Also sends pushes held through an
  owner's quiet hours, every 5 minutes. In-game injury alerts ride the
  weekly compute job instead, right after it records them.
"""
import functools
import logging
import time
import os
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from apscheduler.schedulers.asyncio import AsyncIOScheduler

from app.config import _require
from app.db import get_pool
from app.domain import draft_engine, matchup_context, narrative_engine, recap_release, weekly_stats
from app.domain.season_awards import determine_and_save_season_awards
from app.domain.weekly_team_stats import compute_weekly_team_stats_for_week, lock_power_ranks_for_week
from app.domain import auction_engine, guillotine, kitty, live_activity, win_prob_history
from app.notifications import chug_alerts, game_alerts, inactives
from app.domain.chug_deadline import deadline_from_week_games
from app.domain.week_flip import is_past_week_flip
from app.domain import watch_party as watch_party_domain
from app.domain.chug_debt import compute_chug_debts_for_single_week
from app.domain.chug_standing import accrue_weekly_debt_for_single_week, ensure_chug_deadline_settled
from app.domain.draft_exceptions import DraftError
from app.domain.draft_grades import compute_draft_grades
from app.domain.draft_narratives import generate_draft_narratives
from app.domain.player_projections import sync_projected_points, sync_weekly_projections
from app.draft.manager import manager as draft_manager
from app.gamecast import service as gamecast_service
from app import tv_live
from app.notifications import dispatcher, fantasy_events, injury_events
from app.notifications.draft_events import (
    notify_draft_live,
    notify_draft_room_open,
    notify_draft_starting_soon,
    notify_keeper_deadline_approaching,
    notify_on_the_clock,
)
from app.gamecast.manager import manager as gamecast_manager
from app.providers.espn.adapter import ESPNProvider
from app.providers.espn.config import ESPNConfig, config_for_connection
from app.providers.sleeper.league import SleeperProvider
from app.providers.nfl_stats.espn_public import fetch_injury_news
from app.providers.nfl_scoreboard import get_nfl_scoreboard, get_real_current_week, get_week_scoreboard, is_nfl_game_live
from app.providers.sleeper.ingest import sync_players
from app.providers.sync import run_full_sync, run_live_sync, update_league_state
from app.domain import adp, announcements, rivalry_detection, schedule_builder, waivers
from app.domain.waiver_settings import get_waiver_settings
from app.domain.playoffs import generate_bracket_if_due, resolve_ready_playoff_matchups
from app.queries import league as league_queries
from app.queries import league_espn_connections as espn_connection_queries
from app.queries import league_sleeper_connections as sleeper_connection_queries
from app.queries import watch_party as watch_party_queries
from app import scheduler_lease, scheduler_status
from app.scheduler_status import record_job_run
from app.watch_party.manager import manager as watch_party_manager

logger = logging.getLogger(__name__)

_scheduler: AsyncIOScheduler | None = None


async def _connected_espn_providers(active_season: int) -> list[tuple[int, ESPNProvider]]:
    """Every OTHER league with its own saved ESPN connection (Phase 6 of
    the multi-league migration — see TODO.md's PHASE 9 entry), alongside
    League #1's own env-var-driven config below. A row whose credentials
    can no longer be decrypted (an encryption-key mismatch — see
    app/encryption.py) is logged and skipped, not fatal to every other
    league's sync."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        rows = await espn_connection_queries.list_all_connections(conn)
    providers = []
    for row in rows:
        try:
            config = config_for_connection(row, active_season)
            providers.append((row["league_id"], ESPNProvider(config)))
        except Exception:
            logger.exception("Couldn't build ESPN config for league_id=%s", row["league_id"])
    return providers


async def _connected_providers(active_season: int) -> list[tuple[int, object, object]]:
    """Every connected league, ESPN and Sleeper (2026-10-24): (league_id,
    provider, the connection store to mark sync success/failure on)."""
    out = [(lid, provider, espn_connection_queries) for lid, provider in await _connected_espn_providers(active_season)]
    pool = await get_pool()
    async with pool.acquire() as conn:
        rows = await sleeper_connection_queries.list_all_connections(conn)
    out += [(row["league_id"], SleeperProvider(row["sleeper_league_id"]), sleeper_connection_queries) for row in rows]
    return out


async def _run_full_sync_job():
    espn_config = ESPNConfig()
    provider = ESPNProvider(espn_config)
    results = await run_full_sync(
        provider, espn_config.league_start_season, espn_config.active_season
    )
    logger.info("Scheduled full ESPN sync finished: %s", results)
    record_job_run("full_sync")

    # Every other league with its own saved ESPN connection gets synced
    # too, independently — a broken connection (expired S2/SWID, ESPN
    # league deleted) never blocks League #1's own sync above, or any
    # other connected league's. Only the active season, not a historical
    # backfill range — same scoping as the manual "Sync now" endpoint
    # (app/routers/league_settings.py), since a scheduled tick re-runs
    # regularly anyway.
    pool = await get_pool()
    for league_id, connected_provider, store in await _connected_providers(espn_config.active_season):
        season = espn_config.active_season
        try:
            connected_results = await run_full_sync(connected_provider, season, season, league_id=league_id)
        except Exception as e:
            async with pool.acquire() as conn:
                await store.mark_sync_failure(conn, league_id, str(e))
            logger.exception("Scheduled full ESPN sync failed for league_id=%s", league_id)
            continue

        teams_result = connected_results.get(season, {}).get("teams", {})
        async with pool.acquire() as conn:
            if teams_result.get("status") == "failed":
                await store.mark_sync_failure(conn, league_id, teams_result.get("detail", "Sync failed"))
            else:
                await store.mark_sync_success(conn, league_id)
        logger.info("Scheduled full ESPN sync finished for league_id=%s: %s", league_id, connected_results)


async def _run_live_sync_job():
    games = await get_nfl_scoreboard()
    if not is_nfl_game_live(games):
        return

    espn_config = ESPNConfig()
    provider = ESPNProvider(espn_config)
    season = espn_config.active_season
    week = await get_real_current_week()
    if week is None:
        return

    pool = await get_pool()
    async with pool.acquire() as conn:
        before = await fantasy_events.snapshot_week(conn, season, week)

    results = await run_live_sync(provider, season, week)
    logger.info("Live sync finished (season=%s week=%s): %s", season, week, results)

    # Same "every connected league, independently, best-effort" shape
    # as _run_full_sync_job above — reuses the same real `week`/`games`
    # this tick already fetched for League #1, since it's the same real
    # NFL slate for every league regardless of which fantasy league it
    # is. The fantasy_events diff below runs after all of these, so
    # touchdown and lead-change alerts cover every league, not just
    # League #1.
    for league_id, connected_provider, store in await _connected_providers(season):
        try:
            connected_results = await run_live_sync(connected_provider, season, week, league_id=league_id)
        except Exception as e:
            async with pool.acquire() as conn:
                await store.mark_sync_failure(conn, league_id, str(e))
            logger.exception("Live sync failed for league_id=%s", league_id)
            continue

        matchups_result = connected_results.get("matchups", {})
        async with pool.acquire() as conn:
            if matchups_result.get("status") == "failed":
                await store.mark_sync_failure(conn, league_id, matchups_result.get("detail", "Sync failed"))
            else:
                await store.mark_sync_success(conn, league_id)
        logger.info(
            "Live sync finished for league_id=%s (season=%s week=%s): %s",
            league_id, season, week, connected_results,
        )

    # Diffed against the snapshot above, not derived from `results`
    # (a per-step success/failure summary, not the actual numbers) —
    # see app/notifications/fantasy_events.py's own docstring for why
    # this watches the same real numbers My Team/Matchups already show
    # rather than Gamecast's play-by-play (no fantasy-roster
    # attribution of its own).
    async with pool.acquire() as conn:
        after = await fantasy_events.snapshot_week(conn, season, week)
        await fantasy_events.notify_fantasy_events(conn, season, before, after)
        # Paired TVs hear about it now, not on their next poll (app/tv_live.py).
        await tv_live.publish(conn, season, before, after)
    # Win % through the week, for the living home's turning points.
    try:
        async with pool.acquire() as conn:
            await win_prob_history.capture(conn, season, week)
    except Exception:
        logger.exception("Win % snapshot failed (season=%s week=%s)", season, week)
    record_job_run("live_sync")


async def _run_live_activity_job():
    """The lock-screen / Dynamic Island live score (app/domain/live_activity.py).
    Cheap when nobody has one running and no game is on."""
    pool = await get_pool()
    try:
        counts = await live_activity.run_tick(pool)
    except Exception:
        logger.exception("Live Activity tick failed")
        return
    if any(counts.values()):
        logger.info("Live Activity tick: %s", counts)
    record_job_run("live_activity")


async def _run_game_alerts_job():
    """Pre-kickoff "your starter is Out" and close-game pushes
    (app/notifications/game_alerts.py). Only does real work on a game
    day: when a game is underway or kicks off within the next 100 minutes."""
    games = await get_nfl_scoreboard()
    now = datetime.now(timezone.utc)

    def soon(g):
        if g.get("state") == "in":
            return True
        try:
            start = datetime.fromisoformat((g.get("date") or "").replace("Z", "+00:00"))
        except ValueError:
            return False
        return g.get("state") == "pre" and timedelta(0) <= start - now <= timedelta(minutes=100)

    if not any(soon(g) for g in games):
        return
    season = int(_require("ACTIVE_SEASON"))
    week = await get_real_current_week()
    if week is None:
        return
    pool = await get_pool()
    async with pool.acquire() as conn:
        league_ids = [
            r["league_id"]
            for r in await conn.fetch("SELECT DISTINCT league_id FROM teams_by_season WHERE season = $1", season)
        ]
    for league_id in league_ids:
        try:
            async with pool.acquire() as conn:
                await game_alerts.check_pregame_lineups(conn, season, week, league_id, now)
                await game_alerts.check_close_games(conn, season, week, league_id, now)
        except Exception:
            logger.exception("Game alerts failed (league_id=%s)", league_id)
    # The 90-minute inactive lists (app/notifications/inactives.py) — after
    # the pre-kickoff check above, so a starter already flagged Out isn't
    # pinged twice.
    try:
        await inactives.check_inactives(pool, season, week, games, now)
    except Exception:
        logger.exception("Inactives check failed")
    record_job_run("game_alerts")


async def _run_red_zone_job():
    """Red zone alerts, on their own faster tick than the live sync
    (a trip inside the 20 often lasts under a minute). Only reads the
    public scoreboard, which is already cached for 15 seconds and
    carries each live game's possession and red-zone flags — no ESPN
    league credentials involved."""
    games = await get_nfl_scoreboard()
    if not is_nfl_game_live(games):
        return
    season = int(_require("ACTIVE_SEASON"))
    week = next((g["week"] for g in games if g.get("week")), None)
    pool = await get_pool()
    async with pool.acquire() as conn:
        await fantasy_events.notify_red_zone(conn, season, week, games)


async def _remind_chug_deadlines(pool, season: int, week: int, week_games: list[dict]) -> None:
    deadline = deadline_from_week_games(week_games)
    if deadline is None or not (timedelta(0) < deadline - datetime.now(timezone.utc) <= chug_alerts.REMIND_BEFORE):
        return
    async with pool.acquire() as conn:
        league_ids = [r["id"] for r in await conn.fetch("SELECT id FROM leagues WHERE chug_enabled")]
    for league_id in league_ids:
        try:
            async with pool.acquire() as conn:
                await chug_alerts.remind_deadline(conn, season, week, league_id, deadline)
        except Exception:
            logger.exception("Chug deadline reminders failed (league_id=%s)", league_id)


async def _run_week_settlement_job():
    """Catches a week actually finishing the moment it happens,
    independent of is_nfl_game_live — real report (2026-09): chug
    debts, the chug countdown, and the weekly recap's own eligibility
    all only finalize once a week is genuinely over, but every OTHER
    job that would refresh/settle that state (live sync above, weekly
    compute below) is gated to run only while a real NFL game is live
    somewhere. The instant Monday Night Football's last game ends,
    those jobs go dark until Thursday's next kickoff.

    2026-09-17 fix, real report ("power ranking badges never showed
    up"): weekly_team_stats.compute_weekly_team_stats_for_week (power_
    rank/luck_score/chaos_score/sos — the Standings page's #N badge and
    Game of the Week) has the exact same is_nfl_game_live-gated blind
    spot, one level deeper: it's normally reached via run_live_sync,
    which only ever fires while a game is live, but the stats it
    computes internally require is_week_final — genuinely mutually
    exclusive with "a game from this week is still live." A real
    week 1 confirmed this: team_points_projected (no such gate) filled
    in fine during live ticks, but power_rank/luck_score/chaos_score/
    sos stayed NULL forever once the week actually finished, since no
    live-sync tick ever landed in the gap where the week was both over
    AND a tick happened to fire. Computed here instead, same as chug/
    recap above — no live-game gate, just "is settle_week over."

    Deliberately does NOT decide "is this week over" from
    get_real_current_week() (ESPN's public scoreboard's own week.number
    field) the way this job originally did — real report, same day:
    that field kept reading Week 1 for a long stretch after every
    single Week 1 game had already gone Final, so a rollover-based
    check never fired at all. Instead this checks the CACHED week's own
    real game data directly (the same is_week_final signal
    app/domain/chug_debt.py and narrative_engine.py's own
    _week_completion already rely on) and advances league_state.
    current_week itself the moment that's true — never waiting on
    ESPN's separate counter to agree. update_league_state's own
    GREATEST(...) upsert (app/providers/sync.py) means this can never
    be regressed back down by run_full_sync's once-a-day tick or a
    live-sync tick later calling it with that other, possibly-stale
    value.

    Cheap enough to run often regardless of day/time: get_week_scoreboard
    is the same lightweight, public, keyless NFL scoreboard call every
    other gate here already treats as free. The real (DB-writing,
    LLM-calling) settlement work below only actually runs between a
    week going final and its Tuesday 2 PM Central flip (app/domain/
    week_flip.py) — every step is idempotent, the recap is a cache hit
    after its first generation. Once league_state.current_week has been advanced past a
    week, this job stops re-checking that week's game data at all on
    later ticks (it only ever looks at the CURRENTLY cached week).
    """
    espn_config = ESPNConfig()
    season = espn_config.active_season

    pool = await get_pool()
    async with pool.acquire() as conn:
        cached_week = await league_queries.get_cached_current_week(conn, season)

    if cached_week is None:
        # Nothing synced yet at all for this season — fall back to
        # ESPN's own real counter, same first-ever-boot fallback every
        # other job in this file already uses.
        real_week = await get_real_current_week()
        if real_week is not None:
            await update_league_state(pool, season, real_week, advance=True)
        return

    settle_week = cached_week
    week_games = await get_week_scoreboard(week=settle_week, year=season)
    # Monday afternoon, before the week is final: "⏰ 2 chugs due by
    # kickoff tonight" (app/notifications/chug_alerts.py).
    await _remind_chug_deadlines(pool, season, settle_week, week_games)
    week_is_final = bool(week_games) and all(g.get("completed") for g in week_games)
    if not week_is_final:
        return

    # Every game is final, so this week's lineups are the record from
    # here: its snapshot stops following the live lineup, and lineups
    # open for next week now rather than at the Tuesday flip below.
    async with pool.acquire() as conn:
        if await league_queries.freeze_current_week_lineups(conn, season, settle_week):
            logger.info("Week %s lineups frozen; week %s lineups open (season=%s)", settle_week, settle_week + 1, season)

    async with pool.acquire() as conn:
        league_rows = await conn.fetch(
            "SELECT DISTINCT league_id FROM teams_by_season WHERE season = $1 ORDER BY league_id",
            season,
        )

    for row in league_rows:
        league_id = row["league_id"]
        try:
            async with pool.acquire() as conn:
                await compute_weekly_team_stats_for_week(conn, season, settle_week, league_id)
            # The chug rule is a per-league house rule (2026-10).
            async with pool.acquire() as conn:
                chug_enabled = await conn.fetchval("SELECT chug_enabled FROM leagues WHERE id = $1", league_id)
            if chug_enabled:
                await compute_chug_debts_for_single_week(pool, season, settle_week, league_id)
                await accrue_weekly_debt_for_single_week(pool, season, settle_week, league_id)
                await ensure_chug_deadline_settled(pool, season, settle_week, week_games, league_id=league_id)
                # "You owe 2 chugs from Week 9" at the Tuesday flip, once
                # stat corrections have had a day.
                if is_past_week_flip(week_games):
                    try:
                        async with pool.acquire() as conn:
                            await chug_alerts.notify_chugs_owed(conn, season, settle_week, league_id)
                    except Exception:
                        logger.exception("Chugs owed pushes failed (league_id=%s)", league_id)
            # Idempotent — checks the cache before ever calling the real
            # Anthropic API (see narrative_engine.py), so this is a fast
            # no-op on every tick after the first successful generation,
            # never a second real LLM call or cost.
            async with pool.acquire() as conn:
                await narrative_engine.generate_weekly_recap(conn, season, settle_week, league_id)
            # "You beat X 121.4–98.0 · now 5–1" — once per league-week.
            try:
                async with pool.acquire() as conn:
                    await game_alerts.notify_matchup_finals(conn, season, settle_week, league_id)
            except Exception:
                logger.exception("Matchup final pushes failed (league_id=%s)", league_id)
            # Season awards for every league, not only the synced ones
            # (their full sync also runs this). Idempotent upserts; Manager
            # of the Year waits for the title game (manager_awards.py).
            try:
                async with pool.acquire() as conn:
                    await determine_and_save_season_awards(conn, season, league_id)
            except Exception:
                logger.exception("Season awards failed (league_id=%s)", league_id)
            # Guillotine leagues cut the week's lowest score (a no-op
            # anywhere else, and after the first tick — app/domain/guillotine.py).
            async with pool.acquire() as conn:
                await guillotine.eliminate_for_week(conn, season, settle_week, league_id)
            logger.info(
                "Week settlement finished (season=%s week=%s league_id=%s)", season, settle_week, league_id
            )
        except Exception:
            logger.exception(
                "Week settlement failed (season=%s week=%s league_id=%s)", season, settle_week, league_id
            )
            continue

    # 2026-09-25: the week itself flips at 2 PM Central the Tuesday
    # after its last game (app/domain/week_flip.py), not the instant
    # it's final. Everything above is idempotent, so it simply re-runs
    # each tick between "final" and the flip (keeping chug debts and the
    # recap current); only the flip below waits.
    if not is_past_week_flip(week_games):
        return

    # Only advance our own pointer once settle_week is confirmed done —
    # the NEXT tick re-checks whatever week is cached now the same way,
    # so it keeps advancing one real week at a time as each one actually
    # finishes, never more than one rollover ahead of real completion.
    await update_league_state(pool, season, settle_week + 1, advance=True)

    # Power rankings are decided here, at the flip, and locked for the
    # week (weekly_team_stats.lock_power_ranks_for_week) — computed
    # after the advance so the "has this week flipped" gate agrees.
    for row in league_rows:
        league_id = row["league_id"]
        try:
            async with pool.acquire() as conn:
                await lock_power_ranks_for_week(conn, season, settle_week, league_id)
        except Exception:
            logger.exception(
                "Power rank lock failed (season=%s week=%s league_id=%s)", season, settle_week, league_id
            )

    # The regular season's last flip seeds the playoff bracket by itself
    # (app/domain/playoffs.py's generate_bracket_if_due) — a no-op every
    # other week, for mirrored leagues, and once a bracket exists.
    for row in league_rows:
        league_id = row["league_id"]
        try:
            async with pool.acquire() as conn:
                bracket = await generate_bracket_if_due(conn, season, settle_week, league_id)
            if bracket:
                logger.info("Playoff bracket generated (season=%s league_id=%s, %d games)", season, league_id, len(bracket))
        except Exception:
            logger.exception("Playoff bracket generation failed (season=%s league_id=%s)", season, league_id)

    # The flip is also when the week's recap goes live and everyone gets
    # "Week N Recap LIVE NOW" (app/domain/recap_release.py) — once per
    # league and week, however many times this runs.
    for row in league_rows:
        league_id = row["league_id"]
        try:
            async with pool.acquire() as conn:
                await recap_release.release_and_notify(conn, season, settle_week, league_id)
        except Exception:
            logger.exception("Recap release failed (season=%s week=%s league_id=%s)", season, settle_week, league_id)

    # A finished week is new history, so rivalry suggestions are
    # re-scored here too (app/domain/rivalry_detection.py) — the
    # commissioner hub then shows any new ones to review.
    for row in league_rows:
        league_id = row["league_id"]
        try:
            async with pool.acquire() as conn:
                await rivalry_detection.refresh_suggestions(conn, league_id)
        except Exception:
            logger.exception("Rivalry suggestions failed (season=%s week=%s league_id=%s)", season, settle_week, league_id)

    # Next week's pre-game write-ups, one per matchup, written now so
    # every matchup has one before kickoff (they used to exist only for
    # matchups someone happened to open in time).
    for row in league_rows:
        league_id = row["league_id"]
        try:
            async with pool.acquire() as conn:
                count = await matchup_context.generate_week_previews(conn, season, settle_week + 1, league_id)
            logger.info("Week %s previews ready: %s (league_id=%s)", settle_week + 1, count, league_id)
        except Exception:
            logger.exception("Preview generation failed (season=%s week=%s league_id=%s)", season, settle_week + 1, league_id)

    record_job_run("week_settlement")


async def _run_gamecast_poll_job():
    games = await get_nfl_scoreboard()
    if not is_nfl_game_live(games):
        return

    pool = await get_pool()
    # Plus every game on a Lounge room's TV: the room shows that game on
    # a delay, so its recent history has to keep building even before
    # anyone walks in (app/gamecast/service.py's timeline).
    live_ids = {g["id"] for g in games if g.get("state") == "in"}
    async with pool.acquire() as conn:
        tv_ids = await conn.fetch(
            "SELECT DISTINCT tv_game_id FROM watch_party_rooms WHERE tv_game_id IS NOT NULL AND closed_at IS NULL"
        )
    game_ids = sorted(set(gamecast_manager.live_game_ids()) | ({r["tv_game_id"] for r in tv_ids} & live_ids))
    if not game_ids:
        return  # nobody's actually watching a Gamecast right now
    for game_id in game_ids:
        async with pool.acquire() as conn:
            try:
                game, fantasy_events = await gamecast_service.refresh_game(conn, game_id)
            except Exception:
                logger.exception("Gamecast poll failed for game_id=%s", game_id)
                continue
        # "at" (server time) lets a Lounge room hold this update back
        # until its TV — which runs behind the live data — catches up.
        await gamecast_manager.broadcast_to_game(
            game_id, {"type": "game_state", "game": game.model_dump(mode="json"), "at": time.time()}
        )
        for event in fantasy_events:
            await gamecast_manager.broadcast_to_game(game_id, event)
    logger.info("Gamecast poll finished for %d live game(s)", len(game_ids))


async def _run_watch_party_poll_job():
    """A sibling of _run_gamecast_poll_job above, not a shared loop
    body — this iterates room_ids (watch_party_manager), not game_ids
    (gamecast_manager), and its data source is the fantasy digest built
    from matchup_context (app/domain/watch_party.py), not a per-NFL-
    game refresh. Real fantasy scores only ever change as fast as the
    live ESPN sync job itself runs (LIVE_SYNC_INTERVAL_SECONDS, default
    60s) — polling this faster than that would just recompute the same
    numbers, so this has its own, more relaxed default interval rather
    than reusing Gamecast's 4s one."""
    games = await get_nfl_scoreboard()
    if not is_nfl_game_live(games):
        return

    room_ids = watch_party_manager.live_room_ids()
    if not room_ids:
        return  # nobody's actually in a Watch Party room right now

    pool = await get_pool()
    for room_id in room_ids:
        async with pool.acquire() as conn:
            try:
                room = await watch_party_queries.get_room(conn, room_id)
                if room is None:
                    continue
                digest = await watch_party_domain.build_fantasy_digest(conn, room["league_id"])
            except Exception:
                logger.exception("Watch Party poll failed for room_id=%s", room_id)
                continue
        if digest is not None:
            await watch_party_manager.broadcast_to_room(room_id, digest)
    logger.info("Watch Party poll finished for %d room(s)", len(room_ids))


async def _run_watch_party_sweep_job():
    from app.domain.watch_party_rooms import sweep_rooms
    from app.routers.watch_party import _announce_sweep

    pool = await get_pool()
    try:
        async with pool.acquire() as conn:
            swept = await sweep_rooms(conn, set(watch_party_manager.live_room_ids()))
        await _announce_sweep(swept)
    except Exception:
        logger.exception("Watch Party sweep failed")


async def _run_sleeper_player_sync_job():
    count = await sync_players(await get_pool())
    logger.info("Sleeper player sync finished: %d players upserted", count)
    record_job_run("sleeper_player_sync")


async def _run_adp_snapshot_job():
    today = datetime.now(timezone.utc).astimezone(ZoneInfo("America/Chicago")).date()
    if not adp.in_snapshot_window(today):
        return
    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        saved = await adp.snapshot_preseason_adp(conn, season, today)
    logger.info("ADP snapshot finished: season=%s formats=%s", season, saved)
    record_job_run("adp_snapshot")


async def _run_projection_engine_job():
    from app.domain.projections import engine as projection_engine
    from app.providers.nfl_scoreboard import get_real_current_week

    week = await get_real_current_week()
    if week is None:
        return
    season = int(_require("ACTIVE_SEASON"))
    # The morning run also re-projects every later week (trade values,
    # rest of season); the others only this week.
    morning = datetime.now(ZoneInfo("America/Chicago")).hour < 9
    results = await projection_engine.run_week(await get_pool(), season, week, rest_of_season=morning)
    logger.info("Projection engine finished: season=%s week=%s %s", season, week, results)
    record_job_run("projection_engine")


async def _run_survivor_job():
    from app.domain import survivor
    from app.notifications import dispatcher, formatter, quiet_hours
    from app.queries import owner_preferences as preferences_queries

    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        results = await survivor.run(conn, season)
        now = datetime.now(timezone.utc)

        async def outside_quiet_hours(user_id: int) -> bool:
            # Someone in quiet hours gets the reminder once they end, if
            # the window's still open and they still haven't picked.
            owner_id = await conn.fetchval("SELECT owner_id FROM owner_users WHERE user_id = $1", user_id)
            if owner_id is None:
                return True
            return quiet_hours.quiet_until(await preferences_queries.get_preferences(conn, owner_id), now) is None

        reminders = await survivor.due_reminders(conn, season, now, can_send=outside_quiet_hours)
        for r in reminders:
            # A team's own push switch applies; an account with no team
            # (only in survivor pools) gets it on the phones it registered.
            owner_id = await conn.fetchval("SELECT owner_id FROM owner_users WHERE user_id = $1", r["user_id"])
            if owner_id is not None and not (await preferences_queries.get_preferences(conn, owner_id))["push_enabled"]:
                continue
            await dispatcher.send_to_user(
                conn, r["user_id"],
                formatter.survivor_pick_needed(r["pool_name"], r["week"], r["hours"], r["pool_id"], r["entry_id"], r["lock"]),
            )
    if any(results.values()) or reminders:
        logger.info("Survivor job: %s, %s reminders", results, len(reminders))
    record_job_run("survivor")


async def _run_projected_points_sync_job():
    """Bulk ESPN projected-points sync for the draft pool's inline
    stats (app/domain/player_projections.py) — gated on the same
    ENABLE_ESPN_SYNC_SCHEDULER flag as the full sync above rather than
    its own flag, since this is the same kind of slow-changing seasonal
    ESPN data that job already exists for, just a separate call (a
    League.free_agents() bulk read, not part of run_full_sync's own
    matchup/roster sync)."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        results = await sync_projected_points(conn)
        results["weekly"] = await sync_weekly_projections(conn)
    logger.info("Player projections sync finished: %s", results)
    record_job_run("projected_points_sync")


async def _run_draft_clock_job():
    """Every league with its own in-progress, past-deadline draft gets
    autopicked independently — not just League #1 (see TODO.md's PHASE
    9 entry, "session-resolved active league"). draft.py's WebSocket
    room key is (season, league_id), same reasoning as
    app/draft/manager.py's own docstring: two leagues drafting the same
    real season are two separate rooms, so a tick here can never
    autopick or broadcast into the wrong one."""
    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        due = await conn.fetch(
            "SELECT league_id, draft_type FROM draft_config "
            "WHERE season = $1 AND status = 'in_progress' AND current_pick_deadline IS NOT NULL "
            "AND current_pick_deadline <= $2",
            season, datetime.now(timezone.utc),
        )
        for row in due:
            league_id = row["league_id"]
            # Auction drafts (2026-10): the clock awards the player up
            # for bid or nominates for a nominator who ran out of time.
            if row["draft_type"] == "auction":
                try:
                    event = await auction_engine.tick(conn, season, league_id)
                except DraftError:
                    logger.exception("Auction tick failed for season=%s league_id=%s", season, league_id)
                    continue
                if event:
                    await draft_manager.broadcast_to_draft(
                        (season, league_id),
                        {"type": "auction", "event": event, "auction": await auction_engine.get_state(conn, season, league_id)},
                    )
                continue
            try:
                result = await draft_engine.autopick(conn, season, league_id=league_id)
            except DraftError:
                logger.exception("Draft autopick failed for season=%s league_id=%s", season, league_id)
                continue
            await draft_manager.broadcast_to_draft((season, league_id), {"type": "pick_made", **result})
            await notify_on_the_clock(season, league_id, result["config"])
            logger.info(
                "Draft autopick: season=%s league_id=%s pick=%s", season, league_id, result["pick"]["pick_number"]
            )


async def _run_draft_auto_start_job():
    """Flips a draft from 'not_started' to 'in_progress' on its own once
    the real clock reaches draft_config.scheduled_start (2026-09, "pre-
    draft room" feature) — the server's own clock decides this, not any
    client's, matching the feature's own "server is authoritative"
    requirement for the live/not-live transition. Same "is the draft
    system live" flag as the draft clock job above rather than a new
    env var (same reasoning as _run_draft_starting_soon_job already
    documents for reusing it).

    Every league with its own due, not-yet-started draft gets started
    independently, same "not just League #1" shape as the draft clock
    job. draft_engine.start_draft() has its own guard against double-
    starting (2026-09) — if a commissioner manually clicks "Start
    Draft" in the same instant this tick fires, exactly one of the two
    wins and the other is a clean no-op, never a rewind back to pick 1."""
    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        due = await conn.fetch(
            "SELECT league_id FROM draft_config "
            "WHERE season = $1 AND status = 'not_started' AND scheduled_start IS NOT NULL "
            "AND scheduled_start <= $2",
            season, datetime.now(timezone.utc),
        )
        for row in due:
            league_id = row["league_id"]
            try:
                config = await draft_engine.start_draft(conn, season, league_id=league_id)
            except DraftError:
                logger.exception("Draft auto-start failed for season=%s league_id=%s", season, league_id)
                continue
            await draft_manager.broadcast_to_draft((season, league_id), {"type": "draft_status", "config": config})
            owner_rows = await conn.fetch(
                "SELECT DISTINCT owner_id FROM draft_picks WHERE season = $1 AND league_id = $2",
                season, league_id,
            )
            await notify_draft_live(season, league_id, [r["owner_id"] for r in owner_rows])
            await notify_on_the_clock(season, league_id, config)
            logger.info("Draft auto-started: season=%s league_id=%s", season, league_id)


async def _run_keeper_lock_job():
    """Auto-locks any league's keeper window once its real draft is
    within 1 hour of its own scheduled_start (draft_config.scheduled_start,
    set via PUT /draft/schedule) — before this, locking was manual-only
    (league_keeper_rules.locked_at, previously only ever set by a
    commissioner's own "Lock keepers" click, see queries/keepers.py's
    lock_rules). Every league with real keeper rules gets checked
    independently, same "not just League #1" shape as
    _run_draft_clock_job above. "Uses keepers" means max_keepers > 0 —
    there's no separate per-league flag for this (see
    league_keeper_rules' own schema); a league with no rules row, or
    max_keepers = 0, is simply never selected by this query. lock_rules
    is already idempotent (a no-op once locked_at is set), so a league
    that crosses the threshold gets picked up and locked exactly once
    even though this job re-checks on every tick."""
    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        due = await conn.fetch(
            """
            SELECT lkr.league_id
            FROM league_keeper_rules lkr
            JOIN draft_config dc ON dc.season = lkr.season AND dc.league_id = lkr.league_id
            WHERE lkr.season = $1
              AND lkr.max_keepers > 0
              AND lkr.locked_at IS NULL
              AND dc.scheduled_start IS NOT NULL
              AND dc.scheduled_start - interval '1 hour' <= $2
            """,
            season, datetime.now(timezone.utc),
        )
        for row in due:
            league_id = row["league_id"]
            # Locks and bills franchise tag fees (app/domain/kitty.py).
            locked = await kitty.lock_keepers(conn, season, league_id)
            if locked is not None:
                logger.info("Keeper auto-lock: season=%s league_id=%s", season, league_id)


async def _run_draft_starting_soon_job():
    """Pushes every real drafting owner once, ~15 minutes before their
    league's real draft (draft_config.scheduled_start, PUT /draft/
    schedule) — only ever fires for a draft that hasn't started yet, and
    only once per draft: starting_soon_notified_at is the idempotency
    flag (see its own migration), set right after the push goes out, so
    a league that crosses the threshold gets notified exactly once even
    though this job re-checks on every tick — same shape as
    _run_keeper_lock_job above, just without a natural DB state change
    of its own to key off. The window itself (scheduled_start between
    now and 15 minutes from now) means a league whose reminder job was
    down through the whole window silently misses it rather than
    firing a stale "starting soon" push for a draft that already
    started — an acceptable trade for staying simple."""
    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        due = await conn.fetch(
            """
            SELECT league_id FROM draft_config
            WHERE season = $1 AND status = 'not_started' AND starting_soon_notified_at IS NULL
              AND scheduled_start IS NOT NULL
              AND scheduled_start BETWEEN $2 AND $2 + interval '15 minutes'
            """,
            season, datetime.now(timezone.utc),
        )
        for row in due:
            league_id = row["league_id"]
            owner_rows = await conn.fetch(
                "SELECT DISTINCT owner_id FROM draft_picks WHERE season = $1 AND league_id = $2",
                season, league_id,
            )
            owner_ids = [r["owner_id"] for r in owner_rows]
            await notify_draft_starting_soon(season, league_id, owner_ids, minutes=15)
            await conn.execute(
                "UPDATE draft_config SET starting_soon_notified_at = now() WHERE season = $1 AND league_id = $2",
                season, league_id,
            )
            logger.info("Draft starting-soon reminder sent: season=%s league_id=%s", season, league_id)


async def _run_draft_room_open_job():
    """Pushes every real drafting owner once, the moment the pre-draft
    room actually opens — scheduled_start minus the room's own 1-hour
    window (frontend/src/components/draft/DraftRoom.tsx's
    PRE_DRAFT_WINDOW_MS). room_opened_notified_at is the idempotency
    flag (see its own migration), same simple <=-threshold shape as
    _run_keeper_lock_job/_run_draft_auto_start_job above rather than
    _run_draft_starting_soon_job's bounded window — "the room is open"
    stays true no matter how late this job gets to checking, unlike a
    countdown claim that can go stale, so there's nothing here that
    needs a narrower window to protect against."""
    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        due = await conn.fetch(
            """
            SELECT league_id FROM draft_config
            WHERE season = $1 AND status = 'not_started' AND room_opened_notified_at IS NULL
              AND scheduled_start IS NOT NULL
              AND (scheduled_start - interval '1 hour') <= $2
            """,
            season, datetime.now(timezone.utc),
        )
        for row in due:
            league_id = row["league_id"]
            owner_rows = await conn.fetch(
                "SELECT DISTINCT owner_id FROM draft_picks WHERE season = $1 AND league_id = $2",
                season, league_id,
            )
            owner_ids = [r["owner_id"] for r in owner_rows]
            await notify_draft_room_open(season, league_id, owner_ids)
            await conn.execute(
                "UPDATE draft_config SET room_opened_notified_at = now() WHERE season = $1 AND league_id = $2",
                season, league_id,
            )
            logger.info("Draft room-open notification sent: season=%s league_id=%s", season, league_id)


async def _run_draft_grades_job():
    """Polls for any draft_config with status='complete' and no
    draft_grades computed yet, and computes grades + AI recaps for it —
    the decoupled follow-up to a draft finishing (see
    app/domain/draft_engine.py's _advance_to_next_open_pick, the one
    place a draft actually completes). Deliberately NOT run inline
    there: that function is on the hot path of every single pick, not
    just the last one, and grading needs every team's total before any
    one team's grade is final anyway (it's a batch computation by
    nature, not a per-pick one). No ACTIVE_SEASON scoping — draft_config
    is a tiny table, and a plain sweep for "any newly completed draft"
    means this keeps working across a season rollover with zero extra
    logic. The NOT EXISTS check against draft_grades is the idempotency
    gate — a manual re-trigger is just deleting that season/league's
    rows and waiting for the next tick, same "check whether the derived
    data already exists" pattern this app already prefers over adding a
    tracking column to draft_config itself."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        pending = await conn.fetch(
            """
            SELECT dc.season, dc.league_id FROM draft_config dc
            WHERE dc.status = 'complete'
              AND NOT EXISTS (
                  SELECT 1 FROM draft_grades dg
                  WHERE dg.season = dc.season AND dg.league_id = dc.league_id
              )
            """
        )
        for row in pending:
            season, league_id = row["season"], row["league_id"]
            try:
                count = await compute_draft_grades(conn, season, league_id)
                if count:
                    await generate_draft_narratives(conn, season, league_id)
                    # The schedule comes out once the draft is graded — it
                    # uses the grades to pick the favorite and contenders
                    # (app/domain/schedule_builder.py).
                    if await schedule_builder.release_after_draft(conn, season, league_id):
                        logger.info("Schedule released: season=%s league_id=%s", season, league_id)
                logger.info("Draft grades computed: season=%s league_id=%s teams=%s", season, league_id, count)
            except Exception:
                logger.exception("Draft grade computation failed: season=%s league_id=%s", season, league_id)


async def _run_keeper_deadline_warning_job():
    """Pushes every real drafting owner once, ~30 minutes before their
    league's keeper selection deadline (league_keeper_rules.
    keeper_deadline) — deadline_warning_notified_at is the idempotency
    flag (see its own migration). Only leagues that actually use
    keepers (max_keepers > 0) and haven't locked yet are ever selected,
    same "uses keepers" gate _run_keeper_lock_job above already
    documents. Owners are read off draft_picks (same source every other
    draft-day push in this file uses), which requires a real
    draft_config to already exist for the season — true for any league
    far enough along to have a real keeper_deadline set in the first
    place."""
    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        due = await conn.fetch(
            """
            SELECT lkr.league_id
            FROM league_keeper_rules lkr
            WHERE lkr.season = $1
              AND lkr.max_keepers > 0
              AND lkr.locked_at IS NULL
              AND lkr.deadline_warning_notified_at IS NULL
              AND lkr.keeper_deadline IS NOT NULL
              AND (lkr.keeper_deadline - interval '30 minutes') <= $2
            """,
            season, datetime.now(timezone.utc),
        )
        for row in due:
            league_id = row["league_id"]
            owner_rows = await conn.fetch(
                "SELECT DISTINCT owner_id FROM draft_picks WHERE season = $1 AND league_id = $2",
                season, league_id,
            )
            owner_ids = [r["owner_id"] for r in owner_rows]
            await notify_keeper_deadline_approaching(season, league_id, owner_ids, minutes=30)
            await conn.execute(
                "UPDATE league_keeper_rules SET deadline_warning_notified_at = now() "
                "WHERE season = $1 AND league_id = $2",
                season, league_id,
            )
            logger.info("Keeper-deadline warning sent: season=%s league_id=%s", season, league_id)


async def _run_weekly_compute_job():
    """Sweeps every league with real teams for this season (teams_by_
    season, same table app/queries/league.py's own per-league season
    list already reads) rather than just League #1 — previously the
    single biggest multi-league gap in the app: the league-scoped read
    routers (standings, power rankings, awards) were already fixed to
    respect the caller's active league, but nothing ever computed that
    data for any league except League #1, so a second league's pages
    would render correctly but permanently empty. Same per-league loop
    + per-iteration try/except pattern as _run_draft_grades_job above,
    so one league's failure (compute or playoff resolution) can never
    block another's — most importantly, never blocks League #1's own
    real, live, real-money weekly compute."""
    games = await get_nfl_scoreboard()
    if not is_nfl_game_live(games):
        return

    espn_config = ESPNConfig()
    season = espn_config.active_season
    week = await get_real_current_week()
    if week is None:
        return

    pool = await get_pool()
    async with pool.acquire() as conn:
        league_rows = await conn.fetch(
            "SELECT DISTINCT league_id FROM teams_by_season WHERE season = $1 ORDER BY league_id",
            season,
        )
    league_ids = [row["league_id"] for row in league_rows]

    # Injuries are NFL-wide, so only the first league's compute records
    # them; the other leagues skip that repeat work every round.
    round_started = time.monotonic()
    league_seconds: dict[int, float] = {}
    for index, league_id in enumerate(league_ids):
        league_started = time.monotonic()
        try:
            results = await weekly_stats.compute_and_store_week(
                pool, season, week, league_id=league_id, record_injuries=index == 0
            )
            logger.info(
                "Weekly compute finished (season=%s week=%s league_id=%s): %s", season, week, league_id, results
            )
        except Exception:
            logger.exception("Weekly compute failed: season=%s week=%s league_id=%s", season, week, league_id)
            continue

        # Real scores for this league's week just landed — this is the
        # natural place to check whether any of its playoff bracket
        # nodes (app/domain/playoffs.py) are now fully scored and ready
        # to resolve. A no-op most weeks/leagues (no bracket generated
        # yet, or nothing ready); best-effort so a playoff-resolution
        # failure never breaks the compute step above.
        try:
            async with pool.acquire() as conn:
                resolved = await resolve_ready_playoff_matchups(conn, season, league_id)
            if resolved:
                logger.info("Playoff bracket resolved (season=%s league_id=%s): %s", season, league_id, resolved)
        except Exception:
            logger.exception(
                "Playoff bracket resolution failed (season=%s week=%s league_id=%s)", season, week, league_id
            )
        league_seconds[league_id] = round(time.monotonic() - league_started, 1)

    # In-game injuries were just recorded by the compute above
    # (NFL-wide, not per league), so announce any new ones once here.
    try:
        async with pool.acquire() as conn:
            await injury_events.notify_in_game_injuries(conn, season, week)
    except Exception:
        logger.exception("In-game injury alerts failed (season=%s week=%s)", season, week)

    # The job runs every 20s; a round that takes longer makes the next
    # one skip, so scores land less often. Say where the time went.
    round_seconds = time.monotonic() - round_started
    if round_seconds > 20:
        logger.warning("Weekly compute round took %.1fs (seconds per league: %s)", round_seconds, league_seconds)

    record_job_run("weekly_compute")


async def _run_injury_watch_job():
    feed = await fetch_injury_news()
    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        results = await injury_events.run_injury_watch(conn, season, feed)
    logger.info("Injury watch finished: %s", results)
    record_job_run("injury_watch")


async def _run_deferred_push_job():
    pool = await get_pool()
    async with pool.acquire() as conn:
        delivered = await dispatcher.flush_deferred(conn)
        await dispatcher.prune_inbox(conn)
    if delivered:
        logger.info("Sent %d push(es) held through quiet hours", delivered)


async def _run_waiver_processing_job():
    """See this module's own docstring — resolves every league's expired
    waiver_wire rows. Needs the real current NFL week (to know which
    week's priority order applies); skipped entirely, with no
    record_job_run call, if that isn't resolvable yet (pre-season/
    pre-sync), same "nothing to do" shape as _run_weekly_compute_job's
    own is_nfl_game_live early-return above."""
    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    async with pool.acquire() as conn:
        current_week = await league_queries.get_cached_current_week(conn, season)
        if current_week is None:
            return
        held = await waivers.hold_played_until_wednesday(
            conn, season, await waivers.current_waiver_locked_pro_teams(conn, season)
        )
        if held:
            logger.info("Waiver processing: held %d played player(s) until the Wednesday clear", held)
        due_leagues = await conn.fetch(
            "SELECT DISTINCT league_id FROM waiver_wire WHERE season = $1 AND clears_at <= now()", season,
        )
        for row in due_leagues:
            league_id = row["league_id"]
            results = await waivers.process_expired_waivers(conn, season, league_id, current_week)
            if results:
                logger.info(
                    "Waiver processing: season=%s league_id=%s week=%s results=%s",
                    season, league_id, current_week, results,
                )
                # Tell each team what it won or why a claim failed.
                try:
                    await game_alerts.notify_waiver_results(conn, season, league_id, results)
                except Exception:
                    logger.exception("Waiver result pushes failed (league_id=%s)", league_id)
                # A league whose commissioner wants the results posted
                # in Commish Corner (Commissioner → Waivers).
                if (await get_waiver_settings(conn, league_id))["post_results"]:
                    await announcements.post_waiver_results(conn, season, league_id, results)
    record_job_run("waiver_processing")


async def _run_trade_processing_job():
    """Puts through every trade whose review period ended (or fails it,
    if a player moved), and expires unanswered offers — then tells the
    people involved (app/domain/trades.py's process_due_trades). Rides
    the waiver-processing flag: both are "roster moves that clear on a
    timer". Reading trades also catches anything due (routers/trades.py's
    _catch_up), so this only decides how promptly pushes go out."""
    from app.domain import trades as trades_domain
    from app.notifications import trade_events

    pool = await get_pool()
    async with pool.acquire() as conn:
        changed = await trades_domain.process_due_trades(conn)
        if changed:
            logger.info("Trade processing: %s", [(t["id"], t["status"]) for t in changed])
            await trade_events.notify_processed_batch(conn, changed)
    record_job_run("trade_processing")


async def _run_mirror_job():
    """Mirror mode (2026-10-24, app/domain/league_switch.py): every
    league still on ESPN/Sleeper gets its rosters copied — Sleeper every
    run (5 minutes), ESPN every third — and its rules re-read once a day
    around 4 AM. Then any switch to The Weekend whose week has come is
    carried out."""
    from app.domain import league_switch

    season = int(_require("ACTIVE_SEASON"))
    pool = await get_pool()
    now = datetime.now(timezone.utc)
    async with pool.acquire() as conn:
        rows = [("sleeper", r["league_id"]) for r in await sleeper_connection_queries.list_all_connections(conn)]
        rows += [("espn", r["league_id"]) for r in await espn_connection_queries.list_all_connections(conn)]
        week = await league_queries.get_cached_current_week(conn, season)
    for platform, league_id in rows:
        if platform == "espn" and now.minute % 15 >= 5:
            continue
        try:
            await league_switch.refresh(pool, league_id, season, settings=now.hour == 9 and now.minute < 5)
        except Exception:
            logger.exception("Mirror refresh failed (league %s)", league_id)
    if week:
        switched = await league_switch.process_due(pool, season, week)
        if switched:
            logger.info("Leagues moved to The Weekend: %s", switched)
    record_job_run("mirror")


async def _run_scheduled_posts_job():
    """Posts Commish Corner announcements whose scheduled time has come
    (Commissioner → Commish Corner → Schedule)."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        posted = await announcements.post_due(conn)
    if posted:
        logger.info("Scheduled posts: posted %d Commish Corner announcement(s)", posted)
    record_job_run("scheduled_posts")


async def _run_health_watch_job():
    """Pushes the admins when something on the live system map goes
    wrong or comes back (app/notifications/health_watch.py)."""
    from app.notifications import health_watch

    pool = await get_pool()
    async with pool.acquire() as conn:
        await health_watch.check(conn)


def start_scheduler():
    global _scheduler
    _scheduler = AsyncIOScheduler()
    started_any = False

    if os.getenv("ENABLE_ESPN_SYNC_SCHEDULER", "").lower() in ("1", "true", "yes"):
        interval_hours = int(os.getenv("SYNC_INTERVAL_HOURS", "24"))
        _scheduler.add_job(_run_full_sync_job, "interval", hours=interval_hours, id="espn_full_sync")
        logger.info("Full ESPN sync scheduler started (every %d hours)", interval_hours)
        _scheduler.add_job(
            _run_projected_points_sync_job, "interval", hours=interval_hours, id="espn_projected_points_sync"
        )
        logger.info("ESPN projected-points sync scheduler started (every %d hours)", interval_hours)
        started_any = True

    if os.getenv("ENABLE_LIVE_SYNC_SCHEDULER", "").lower() in ("1", "true", "yes"):
        # Seconds, not minutes — was LIVE_SYNC_INTERVAL_MINUTES (default
        # 5 min) until the project owner asked for fantasy points to
        # track a live touchdown much closer to real time. 60s is a
        # meaningfully faster cadence against ESPN's undocumented
        # private fantasy API while still being a safe rate for a
        # single small league (not polled at all outside a live game
        # window either way — see is_nfl_game_live above).
        interval_seconds = int(os.getenv("LIVE_SYNC_INTERVAL_SECONDS", "60"))
        _scheduler.add_job(_run_live_sync_job, "interval", seconds=interval_seconds, id="espn_live_sync")
        red_zone_seconds = int(os.getenv("RED_ZONE_POLL_INTERVAL_SECONDS", "20"))
        _scheduler.add_job(_run_red_zone_job, "interval", seconds=red_zone_seconds, id="red_zone_alerts")
        # Lock-screen live scores: runs all the time (an "end" can come
        # after the last game), but does nothing without a Live Activity
        # running or a game on.
        _scheduler.add_job(_run_game_alerts_job, "interval", minutes=5, id="game_alerts")
        live_activity_seconds = int(os.getenv("LIVE_ACTIVITY_INTERVAL_SECONDS", "30"))
        _scheduler.add_job(_run_live_activity_job, "interval", seconds=live_activity_seconds, id="live_activity")
        logger.info(
            "Live ESPN sync scheduler started (every %d seconds, only during NFL game windows)",
            interval_seconds,
        )
        started_any = True

    if os.getenv("ENABLE_WEEK_SETTLEMENT_SCHEDULER", "").lower() in ("1", "true", "yes"):
        # See _run_week_settlement_job's own docstring for why this is
        # a separate job from live sync above rather than just widening
        # that one's is_nfl_game_live gate: this needs to keep checking
        # all week long (not just during a live game window), but the
        # real settlement work it does only actually runs once per real
        # rollover, so a several-minute interval both catches up
        # promptly and stays cheap the rest of the time.
        interval_seconds = int(os.getenv("WEEK_SETTLEMENT_INTERVAL_SECONDS", "300"))
        _scheduler.add_job(_run_week_settlement_job, "interval", seconds=interval_seconds, id="week_settlement")
        logger.info("Week settlement scheduler started (every %d seconds, all week)", interval_seconds)
        started_any = True

    if os.getenv("ENABLE_GAMECAST_SCHEDULER", "").lower() in ("1", "true", "yes"):
        interval_seconds = int(os.getenv("GAMECAST_POLL_INTERVAL_SECONDS", "4"))
        _scheduler.add_job(_run_gamecast_poll_job, "interval", seconds=interval_seconds, id="gamecast_poll")
        logger.info(
            "Gamecast poll scheduler started (every %d seconds, only during NFL game windows with active viewers)",
            interval_seconds,
        )
        started_any = True

    if os.getenv("ENABLE_WATCH_PARTY_SCHEDULER", "").lower() in ("1", "true", "yes"):
        interval_seconds = int(os.getenv("WATCH_PARTY_POLL_INTERVAL_SECONDS", "30"))
        _scheduler.add_job(_run_watch_party_poll_job, "interval", seconds=interval_seconds, id="watch_party_poll")
        # Clears finished games off Lounge TVs and closes empty parties
        # (app/domain/watch_party_rooms.py) — not gated on a live game,
        # since a game ending is exactly when it's needed.
        _scheduler.add_job(_run_watch_party_sweep_job, "interval", seconds=120, id="watch_party_sweep")
        logger.info(
            "Watch Party poll scheduler started (every %d seconds, only during NFL game windows with active rooms)",
            interval_seconds,
        )
        started_any = True

    if os.getenv("ENABLE_SLEEPER_PLAYER_SYNC_SCHEDULER", "").lower() in ("1", "true", "yes"):
        # A fixed daily time, not interval(hours=24): an interval's first
        # run is 24h after process start, so every deploy/restart pushed
        # it back another day — with several deploys a day it almost
        # never ran, leaving injury statuses days stale (real report,
        # 2026-09-23: a player upgraded Out -> Doubtful still read Out).
        # 7 PM Central (commissioner's choice, 2026-09-23) catches the
        # day's practice reports and IR placements the same evening;
        # 8 AM, noon and 4 PM added 2026-11-10 so trades and signings
        # change a player's team the same day. Four is the ceiling —
        # Sleeper asks for one pull a day of this endpoint
        # (app/providers/sleeper/client.py). America/Chicago follows
        # CST/CDT automatically.
        _scheduler.add_job(
            _run_sleeper_player_sync_job, "cron", hour="8,12,16,19", minute=0,
            timezone="America/Chicago", id="sleeper_player_sync",
        )
        logger.info("Sleeper player sync scheduler started (8 AM, noon, 4 PM and 7 PM Central)")
        started_any = True

    if os.getenv("ENABLE_PROJECTION_ENGINE_SCHEDULER", "").lower() in ("1", "true", "yes"):
        for job_id, trigger in (
            ("projection_engine_morning", {"hour": 6, "minute": 0}),
            ("projection_engine_noon", {"hour": 12, "minute": 0}),
            ("projection_engine_inactives", {"day_of_week": "sun", "hour": 10, "minute": 45}),
            ("projection_engine_late_inactives", {"day_of_week": "sun", "hour": 14, "minute": 5}),
            ("projection_engine_night_inactives", {"day_of_week": "sun,mon,thu", "hour": 18, "minute": 0}),
        ):
            _scheduler.add_job(
                _run_projection_engine_job, "cron", timezone="America/Chicago", id=job_id, **trigger,
            )
        logger.info("Projection engine scheduler started (6 AM + noon Central, plus each inactives window)")
        started_any = True

    if os.getenv("ENABLE_SURVIVOR_SCHEDULER", "").lower() in ("1", "true", "yes"):
        _scheduler.add_job(_run_survivor_job, "interval", minutes=5, id="survivor", max_instances=1, coalesce=True)
        logger.info("Survivor scheduler started (every 5 minutes)")
        started_any = True

    if os.getenv("ENABLE_ADP_SNAPSHOT_SCHEDULER", "").lower() in ("1", "true", "yes"):
        _scheduler.add_job(
            _run_adp_snapshot_job, "cron", hour=6, minute=0, timezone="America/Chicago", id="adp_snapshot",
        )
        logger.info("ADP snapshot scheduler started (daily at 6:00 AM Central, Jul 15 - Sep 15)")
        started_any = True

    if os.getenv("ENABLE_DRAFT_CLOCK_SCHEDULER", "").lower() in ("1", "true", "yes"):
        _scheduler.add_job(_run_draft_clock_job, "interval", seconds=2, id="draft_clock")
        logger.info("Draft clock scheduler started (every 2 seconds)")
        # Same enable flag as the clock above — both are "is the draft
        # system live" concerns, not worth a second env var for the
        # commissioner to remember to set.
        _scheduler.add_job(_run_draft_starting_soon_job, "interval", seconds=60, id="draft_starting_soon")
        logger.info("Draft starting-soon reminder scheduler started (every 60 seconds)")
        _scheduler.add_job(_run_draft_auto_start_job, "interval", seconds=2, id="draft_auto_start")
        logger.info("Draft auto-start scheduler started (every 2 seconds)")
        _scheduler.add_job(_run_draft_room_open_job, "interval", seconds=60, id="draft_room_open")
        logger.info("Draft room-open reminder scheduler started (every 60 seconds)")
        _scheduler.add_job(_run_draft_grades_job, "interval", seconds=60, id="draft_grades")
        logger.info("Draft grades scheduler started (every 60 seconds)")
        started_any = True

    if os.getenv("ENABLE_KEEPER_LOCK_SCHEDULER", "").lower() in ("1", "true", "yes"):
        _scheduler.add_job(_run_keeper_lock_job, "interval", seconds=60, id="keeper_lock")
        logger.info("Keeper auto-lock scheduler started (every 60 seconds)")
        # Same enable flag as the lock job above — both are "is the keeper
        # deadline system live" concerns, not worth a second env var.
        _scheduler.add_job(_run_keeper_deadline_warning_job, "interval", seconds=60, id="keeper_deadline_warning")
        logger.info("Keeper-deadline warning scheduler started (every 60 seconds)")
        started_any = True

    if os.getenv("ENABLE_WEEKLY_COMPUTE_SCHEDULER", "").lower() in ("1", "true", "yes"):
        # 20s (was 120s): this job is the only thing that turns a real
        # play into fantasy points, so its interval was most of the
        # play-to-app delay (2026-09 report: "takes a long time for the
        # scores to update anywhere"). Affordable now that every league
        # in a tick shares one fetch per game and finished games are
        # cached (espn_public._GAME_STATS_CACHE), and the upserts are
        # batched (weekly_stats._upsert_player_week_stats). A tick that
        # overruns just skips the next one (APScheduler's default
        # max_instances=1), never stacks.
        interval_seconds = int(os.getenv("WEEKLY_COMPUTE_INTERVAL_SECONDS", "20"))
        _scheduler.add_job(_run_weekly_compute_job, "interval", seconds=interval_seconds, id="weekly_compute")
        logger.info(
            "Weekly compute scheduler started (every %d seconds, only during NFL game windows)",
            interval_seconds,
        )
        started_any = True

    if os.getenv("ENABLE_WAIVER_PROCESSING_SCHEDULER", "").lower() in ("1", "true", "yes"):
        interval_seconds = int(os.getenv("WAIVER_PROCESSING_INTERVAL_SECONDS", "3600"))
        _scheduler.add_job(_run_waiver_processing_job, "interval", seconds=interval_seconds, id="waiver_processing")
        _scheduler.add_job(_run_trade_processing_job, "interval", seconds=60, id="trade_processing")
        _scheduler.add_job(_run_scheduled_posts_job, "interval", seconds=60, id="scheduled_posts")
        _scheduler.add_job(_run_mirror_job, "interval", seconds=300, id="mirror")
        logger.info("Waiver processing scheduler started (every %d seconds)", interval_seconds)
        started_any = True

    if os.getenv("ENABLE_INJURY_ALERTS_SCHEDULER", "").lower() in ("1", "true", "yes"):
        # One small public ESPN call a run, so every 15 minutes is cheap;
        # quiet hours still hold the overnight pushes until morning.
        every_minutes = int(os.getenv("INJURY_WATCH_EVERY_MINUTES", "15"))
        _scheduler.add_job(
            _run_injury_watch_job, "cron", minute=f"*/{every_minutes}",
            timezone="America/Chicago", id="injury_watch", max_instances=1, coalesce=True,
        )
        _scheduler.add_job(_run_deferred_push_job, "interval", minutes=5, id="deferred_pushes")
        logger.info("Injury alerts scheduler started (every %d minutes)", every_minutes)
        started_any = True

    if os.getenv("ENABLE_HEALTH_WATCH_SCHEDULER", "").lower() in ("1", "true", "yes"):
        _scheduler.add_job(_run_health_watch_job, "interval", seconds=60, id="health_watch")
        logger.info("Health watch scheduler started (every minute)")
        started_any = True

    if started_any:
        # Only the copy holding the lease runs anything (see
        # app/scheduler_lease.py) — every job above skips its tick
        # otherwise. The heartbeat runs first thing, so the lease is
        # settled before the first job comes due.
        for job in _scheduler.get_jobs():
            job.modify(func=_leader_only(job.func, job.id))
        _scheduler.add_job(
            scheduler_lease.heartbeat, "interval", seconds=scheduler_lease.HEARTBEAT_SECONDS,
            id="scheduler_lease", next_run_time=datetime.now(timezone.utc),
        )
        _scheduler.start()
    else:
        _scheduler = None


def _leader_only(func, job_id: str):
    @functools.wraps(func)
    async def run(*args, **kwargs):
        if not scheduler_lease.is_leader():
            return None
        try:
            result = await func(*args, **kwargs)
        except Exception as error:
            scheduler_status.record_tick(job_id, ok=False, error=repr(error)[:300])
            raise
        scheduler_status.record_tick(job_id, ok=True)
        return result
    return run


async def stop_scheduler():
    global _scheduler
    if _scheduler is not None:
        _scheduler.shutdown()
        _scheduler = None
        await scheduler_lease.give_up()
