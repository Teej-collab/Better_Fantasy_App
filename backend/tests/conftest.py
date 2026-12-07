import asyncio
import os
import uuid

import httpx
import pytest
import pytest_asyncio
from starlette.testclient import WebSocketTestSession

# Forces app/gamecast/providers/__init__.py's factory to the deterministic,
# no-network mock provider (fixed game ids "mock-kc-buf"/"mock-sf-dal",
# always in-progress) for the whole test run — set before any test module
# imports app.main / touches the gamecast router, since the factory caches
# whichever provider it picks as a singleton on first use. Without this,
# tests would hit the real ESPNNFLDataProvider (the default outside tests
# now — see that module's docstring) against a real network, which is both
# slow/flaky in CI and would 404 immediately since "mock-kc-buf" isn't a
# real ESPN event id.
os.environ.setdefault("GAMECAST_PROVIDER", "mock")

from app import db as db_module
from app.auth.rate_limit import reset_for_tests as _reset_rate_limits_for_tests
from app.config import DEFAULT_LEAGUE_ID
from app.db import get_pool
from app.providers.espn.config import ESPNConfig
from app.providers import ffc_adp, nfl_scoreboard
from app.providers.nfl_scoreboard import clear_scoreboard_cache
from app.providers.nfl_stats.espn_public import clear_game_stats_cache

# Pools stashed here by tests/test_chat.py and tests/test_gamecast_router.py's
# _use_fresh_pool_for_websocket() helper, to be closed on the NEXT test's
# setup rather than immediately. Those helpers reset db_module._pool mid-test
# (WebSocket tests run the ASGI app on its own event loop via starlette's
# TestClient, so the pool has to be recreated on that loop) — but the pool
# being discarded is still the exact object this same test's own `pool`
# fixture and cleanup_test_season teardown (below) are holding a reference
# to and will still use before the test finishes. Closing it immediately
# breaks that teardown ("pool is closed"); leaking it forever exhausts
# Postgres's max_connections a couple dozen WebSocket tests into a full
# suite run (TooManyConnectionsError). Closing it here, at the start of the
# NEXT test — after the test that stashed it, and all of that test's own
# fixture teardown, have fully finished — is the one point in time where
# it's both safe and prompt.
_pending_pool_close: list = []


async def _close_pool_on_this_loop():
    pool = db_module._pool
    if pool is None or pool._loop is not asyncio.get_running_loop():
        return
    try:
        await asyncio.wait_for(pool.close(), 5)
    except Exception:
        pool.terminate()


_original_ws_session_exit = WebSocketTestSession.__exit__


def _ws_session_exit_closing_its_pool(self, *args):
    """TestClient runs the app on a loop that dies when the WebSocket
    session ends, and the pool the app made on it can't be closed after
    that: close() raises "Event loop is closed", and dropping its
    sockets abruptly made the pooler kill other connections mid-query.
    So close it here, on that loop, while it's still running. db_module.
    _pool keeps pointing at the closed pool, so anything the app still
    runs on teardown errors out instead of quietly opening a new one."""
    try:
        self.portal.call(_close_pool_on_this_loop)
    except Exception:
        pass
    return _original_ws_session_exit(self, *args)


WebSocketTestSession.__exit__ = _ws_session_exit_closing_its_pool


# MUST be a season number that can never be a real league season, ever.
# cleanup_test_season below runs after every single test and does an
# unscoped `DELETE FROM <table> WHERE season = TEST_SEASON` — the app's
# default DATABASE_URL is production (the same DB the live league uses,
# see DEVELOPMENT.md), so if this ever collides with a real season, that
# season's real data gets silently wiped the moment any test runs.
# This happened for real: TEST_SEASON was 2024, the league's real 2024
# season had no data yet at the time, so the collision was invisible —
# until 2024 was backfilled with real data and the very next test run
# deleted all of it. A year like 1900 can't ever collide, by
# construction — don't "fix" this back to a real-looking year.
TEST_SEASON = 1900


@pytest_asyncio.fixture
async def _close_pool_stashed_by_a_websocket_test():
    # Every WebSocket test stashes two pools (the test's own, then the
    # one TestClient's loop made), so drain the whole list: popping just
    # one leaked a pool per test and hit the pooler's 200-client cap
    # (EMAXCONN) a couple dozen WebSocket tests into a run.
    while _pending_pool_close:
        old_pool = _pending_pool_close.pop()
        # TestClient's own pool was already closed on its loop by the
        # WebSocketTestSession.__exit__ patch above.
        if old_pool._loop.is_closed():
            continue
        try:
            await old_pool.close()
        except Exception:
            pass


@pytest_asyncio.fixture
async def pool(_close_pool_stashed_by_a_websocket_test):
    return await get_pool()


async def make_safe_session_user_id(pool) -> int:
    """A fresh, real, isolated (test-%-email) users row with a known
    token_version=1 — for the ~8 test files whose local
    _session_cookie() helpers used to hardcode the real production
    user_id=1 to mint session tokens against. That hardcoding broke for
    real (2026-09): app/main.py's session_revocation middleware checks
    a token's token_version claim against users.token_version fresh on
    every request, and the real production user_id=1's value had since
    moved on from genuine logout activity, 401ing every one of those
    tests' otherwise-unrelated requests at once — the same root cause
    test_draft_router.py's own docstring already called out ("a
    hardcoded user_id=1 would silently read/depend on the real
    production owner's own row rather than isolated test data").

    A plain per-call insert (not a shared/cached id) rather than one
    reusable row set up once — a session- or module-scoped version, or
    any value handed across modules via a plain Python import, silently
    breaks here: tests/ has no __init__.py, so pytest's own conftest.py
    auto-discovery and a test file's `from tests.conftest import X`
    load two SEPARATE module instances of this file, each with its own
    copy of any shared mutable state — a fixture-side mutation is
    invisible to the copy a test file imported (caught by adding a
    debug print on both sides: the fixture really did set its own
    value, but decode_session_token, at the actual request, still saw
    the untouched initial placeholder). A plain function call, invoked
    directly from within each test via `pool` (a parameter every
    affected test already has), sidesteps that split entirely — no
    shared state to duplicate. Whatever's created is swept up by
    cleanup_test_season's normal `DELETE FROM users WHERE email LIKE
    'test-%'` at the end of that same test, same as any other test
    fixture row.

    active_league_id is set to DEFAULT_LEAGUE_ID up front, matching
    where these same test files' own seeded owners/teams already live
    (no explicit league_id override in any of them) — routes gated by
    require_active_league_id (app/auth/league_context.py) need a real
    active league, which the real production account these tests used
    to borrow had simply by being a genuine long-time member; a brand
    new row has none unless this sets it."""
    async with pool.acquire() as conn:
        return await conn.fetchval(
            """
            INSERT INTO users (email, password_hash, display_name, token_version, active_league_id)
            VALUES ($1, 'x', 'Test Session User', 1, $2)
            RETURNING id
            """,
            f"test-session-user-{uuid.uuid4().hex[:16]}@example.com",
            DEFAULT_LEAGUE_ID,
        )


async def make_safe_session_user_id_for_owner(pool, owner_id: int) -> int:
    """Like make_safe_session_user_id, but also links the new user_id to
    the given owner_id (an owner_users row) — matching what every real
    login path already does (app/queries/auth.py's
    get_or_create_user_for_owner / get_or_create_user_for_google) before
    minting a token with that owner_id in it.

    2026-09 addition: app/auth/league_context.py's resolve_owner_id does
    a LIVE lookup (SELECT owner_id FROM owner_users WHERE user_id = $1)
    now, the same fix already applied to is_commissioner a month
    earlier — the JWT's own owner_id claim is no longer trusted
    directly anywhere. A test that hand-crafts a token via
    create_session_token(owner_id=X) using a plain
    make_safe_session_user_id() (no real link) used to work, since the
    old code trusted that claim outright; it now resolves to None
    instead, and the request proceeds as if the caller had no owner at
    all — a real, confusing failure mode (a 403/404 that looks like an
    authorization bug, not a fixture gap) unless every such helper is
    updated to use this instead.

    2026-09-22 update (co-owner invites): owner_users.owner_id is no
    longer unique — a real owner can have more than one linked user —
    so this INSERTs a new row rather than UPDATEing a single column.
    Still guarded by owner_users.user_id's own UNIQUE constraint, same
    as production."""
    user_id = await make_safe_session_user_id(pool)
    async with pool.acquire() as conn:
        await conn.execute("INSERT INTO owner_users (owner_id, user_id) VALUES ($1, $2)", owner_id, user_id)
    return user_id


@pytest.fixture(autouse=True)
def _reset_rate_limits():
    """httpx's ASGITransport (every test client in this suite) reports
    the same fixed fake IP for every request, so without this, every
    /auth/signup or /auth/login call across the WHOLE suite would share
    one in-memory IP rate-limit bucket (app/auth/rate_limit.py) — a
    real full-suite run does far more than that limit's threshold
    across all test files combined, tripping 429s on later tests that
    have nothing to do with rate limiting. See reset_for_tests()'s own
    docstring."""
    _reset_rate_limits_for_tests()


@pytest.fixture(autouse=True)
def _reset_scoreboard_cache(monkeypatch):
    """app/providers/nfl_scoreboard.py caches ESPN responses for a few
    seconds — without this, one test's faked scoreboard would be served
    to the next test that fakes a different one. Same for
    espn_public's per-game stats cache. Its database snapshots are off
    for the same reason."""
    monkeypatch.setattr(nfl_scoreboard, "persist_snapshots", False)
    clear_scoreboard_cache()
    clear_game_stats_cache()


@pytest.fixture(autouse=True)
def _no_live_adp_feed(monkeypatch):
    """start_draft pins ADP (app/domain/adp.py) and fetches today's copy
    from Fantasy Football Calculator when none is saved — every draft
    test would hit the real API without this. A test that wants ADP
    patches ffc_adp.fetch_adp itself."""
    async def _offline(*args, **kwargs):
        raise httpx.ConnectError("ADP feed is off in tests")

    monkeypatch.setattr(ffc_adp, "fetch_adp", _offline)


@pytest_asyncio.fixture(autouse=True)
async def cleanup_test_season(pool):
    yield
    async with pool.acquire() as conn:
        await conn.execute("DELETE FROM league_state WHERE season = $1", TEST_SEASON)
        await conn.execute("DELETE FROM team_bye_weeks WHERE season = $1", TEST_SEASON)
        # TEST_SEASON - 1 too, not just TEST_SEASON: keeper tests
        # (test_keepers.py) seed a "prior season" roster to pick keepers
        # from, the first tests in this suite to need that concept.
        await conn.execute("DELETE FROM rosters WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        # Also TEST_SEASON - 1: get_playoff_team_count (queries/league.py)
        # looks at the most recent PRIOR season's real is_playoff
        # matchups, so its own test seeds one — must go before the
        # teams_by_season DELETE below (matchups.home/away_team_id ->
        # teams_by_season.id) or that FK-violates for TEST_SEASON - 1
        # rows the same way this file already guards against elsewhere.
        await conn.execute("DELETE FROM matchups WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        # playoff_bracket_matchups references teams_by_season, so it has
        # to go before the teams_by_season DELETE below too — same
        # reasoning as matchups just above (and after it, since matchups
        # itself references playoff_bracket_matchups).
        await conn.execute(
            "DELETE FROM playoff_bracket_matchups WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1]
        )
        await conn.execute(
            "DELETE FROM league_playoff_settings WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1]
        )
        await conn.execute("DELETE FROM bench_crimes WHERE season = $1", TEST_SEASON)
        await conn.execute("DELETE FROM weekly_team_stats WHERE season = $1", TEST_SEASON)
        await conn.execute("DELETE FROM final_standings WHERE season = $1", TEST_SEASON)
        await conn.execute("DELETE FROM weekly_narratives WHERE season = $1", TEST_SEASON)
        # Also TEST_SEASON - 1: narrative_engine's career-context test
        # seeds a "last season" champion so it can assert real
        # championship-history text distinct from the current season's
        # own data — same TEST_SEASON - 1 pattern already established
        # above for rosters/matchups, for the same reason (owners.
        # owner_id is referenced by this row and must be free to delete
        # below).
        await conn.execute("DELETE FROM season_champions WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM season_awards WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM chug_debts WHERE season = $1", TEST_SEASON)
        await conn.execute("DELETE FROM chug_scores WHERE season = $1", TEST_SEASON)
        await conn.execute("DELETE FROM chug_deadline_settlements WHERE season = $1", TEST_SEASON)
        await conn.execute("DELETE FROM chug_debt_accruals WHERE season = $1", TEST_SEASON)
        await conn.execute("DELETE FROM chug_standing WHERE season = $1", TEST_SEASON)
        # rivalries.owner_a_id/owner_b_id and messages.owner_id -> owners.owner_id,
        # so both have to go before deleting owners below (neither has a season
        # column to scope by — every test owner is 'test-%', so that's the only
        # signal here). Individual chat tests already clean up their own rows,
        # but this is the backstop if a test fails before it gets there.
        await conn.execute(
            "DELETE FROM rivalries WHERE owner_a_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%') "
            "OR owner_b_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        # owner_preferences.owner_id -> owners.owner_id, one row per owner,
        # no season column to scope by (same reasoning as rivalries above).
        await conn.execute(
            "DELETE FROM owner_preferences WHERE owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        # push_subscriptions.owner_id -> owners.owner_id, same reasoning —
        # no season column, one/many rows per owner, must go before the
        # owner DELETE below or it FK-violates.
        await conn.execute(
            "DELETE FROM push_subscriptions WHERE owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        # native_push_tokens.owner_id -> owners.owner_id (migration
        # 796e33a7e4dd, the APNs/FCM analog of push_subscriptions above)
        # — same reasoning, same FK, must go before the owner DELETE.
        await conn.execute(
            "DELETE FROM native_push_tokens WHERE owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        # deferred_notifications.owner_id -> owners.owner_id (migration
        # f3a9c1e5b7d2, pushes held through quiet hours) — same FK.
        await conn.execute(
            "DELETE FROM deferred_notifications WHERE owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        # used_oauth_tickets (migration 4b0f790da9c8) has no owner_id/
        # season column at all — it's keyed by jti, an opaque per-ticket
        # id, not FK'd to anything. Real callers (app/routers/auth.py's
        # redeem_native_oauth_ticket) never generate a "test-"-prefixed
        # jti; test_native_oauth.py's own _mint_ticket helper always
        # does, specifically so this sweep can find and remove them —
        # without it, a test that hardcodes/reuses a jti would collide
        # with its own prior run's already-redeemed row on the NEXT run
        # and get rejected as a false replay.
        await conn.execute("DELETE FROM used_oauth_tickets WHERE jti LIKE 'test-%'")
        # Chat v2: reactions/mentions reference messages, so they go first;
        # conversation_participants references conversations, so it goes
        # before the orphaned-direct-conversation cleanup. Tests never touch
        # the real seeded league conversation (only ever create their own
        # fresh conversations with test owners), so this can't ever delete
        # real chat data — only conversations a test itself created.
        await conn.execute(
            "DELETE FROM message_reactions WHERE owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        await conn.execute(
            "DELETE FROM message_mentions WHERE owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        await conn.execute(
            "DELETE FROM owner_blocks WHERE blocker_owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%') "
            "OR blocked_owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        await conn.execute(
            "DELETE FROM messages WHERE owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        await conn.execute(
            "DELETE FROM conversation_participants WHERE owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        await conn.execute(
            "DELETE FROM conversations WHERE type IN ('direct', 'group') "
            "AND id NOT IN (SELECT conversation_id FROM conversation_participants)"
        )
        # trade_assets/trades reference teams_by_season(id) (and
        # trade_assets also references players), so both have to go
        # before the teams_by_season/players DELETEs below — child
        # (trade_assets) before parent (trades), same ordering
        # discipline as current_rosters/draft_picks just below.
        await conn.execute(
            "DELETE FROM trade_assets WHERE trade_id IN (SELECT id FROM trades WHERE season = ANY($1::int[]))",
            [TEST_SEASON, TEST_SEASON - 1],
        )
        await conn.execute("DELETE FROM trades WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM future_picks WHERE season BETWEEN $1 AND $2", TEST_SEASON - 1, TEST_SEASON + 3)
        await conn.execute("DELETE FROM league_kitty_entries WHERE season BETWEEN $1 AND $2", TEST_SEASON - 1, TEST_SEASON + 3)
        await conn.execute("DELETE FROM league_trade_settings WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        # current_rosters/draft_picks/roster_history/roster_transactions
        # reference teams_by_season(id), so they have to go before the
        # teams_by_season DELETE below.
        await conn.execute("DELETE FROM locked_departures WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM current_rosters WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM roster_transactions WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM history_moves WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM history_draft_picks WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM roster_history WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM draft_picks WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        # waiver_claims/waiver_wire reference players(sleeper_player_id)
        # and teams_by_season(id); team_waiver_priority references
        # teams_by_season(id) — all three have to go before both the
        # teams_by_season DELETE below and the players DELETE further
        # down.
        await conn.execute("DELETE FROM waiver_claims WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM waiver_wire WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute(
            "DELETE FROM team_waiver_priority WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1]
        )
        # draft_queue_items/draft_room_messages/draft_grades/draft_narratives
        # reference owners(owner_id), so they have to go before the owners
        # DELETE further below.
        await conn.execute("DELETE FROM draft_queue_items WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM draft_room_messages WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM draft_grades WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM draft_narratives WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM draft_config WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        # After draft_config (its adp_snapshot_id points here).
        await conn.execute("DELETE FROM adp_snapshots WHERE season = $1", TEST_SEASON)
        await conn.execute("DELETE FROM draft_projection_snapshots WHERE season = $1", TEST_SEASON)
        await conn.execute(
            "DELETE FROM league_draft_schedule WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1]
        )
        await conn.execute(
            "DELETE FROM league_roster_slots_settings WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1]
        )
        await conn.execute("DELETE FROM player_week_stats WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute(
            "DELETE FROM player_weekly_projections WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1]
        )
        await conn.execute("DELETE FROM survivor_pools WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        for table in ("league_player_projections", "projection_lines", "projection_accuracy", "nfl_game_lines", "nfl_player_weeks"):
            await conn.execute(f"DELETE FROM {table} WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])  # noqa: S608
        await conn.execute("DELETE FROM league_scoring_rules WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM teams_by_season WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        # keeper_selections.owner_id -> owners.owner_id, so it goes before
        # the owner DELETE below like rivalries/owner_preferences above —
        # by owner (test-% pattern) rather than by season since a keeper
        # test may write rows for TEST_SEASON *and* TEST_SEASON - 1 (last
        # year's picks, for carryover tests). league_keeper_rules has no
        # owner_id column, so that one's still scoped by season directly.
        await conn.execute(
            "DELETE FROM keeper_selections WHERE owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        await conn.execute("DELETE FROM league_keeper_rules WHERE season = ANY($1::int[])", [TEST_SEASON, TEST_SEASON - 1])
        await conn.execute("DELETE FROM notification_once WHERE key LIKE $1", f"keeper-nudge:%:{TEST_SEASON}:%")
        # Leagues a test created directly via POST /leagues, and
        # everything that references leagues.id, cleaned up FIRST and
        # entirely before any owners/users deletion below — a test
        # league's own creator (leagues.created_by_user_id -> users.id)
        # is very often also one of the owner_users-linked users
        # cleaned up next, and deleting that user before its league is
        # gone is a real FK violation, not a hypothetical one (caught
        # directly: test_draft_router.py's commissioner-seeding helper
        # creates exactly this shape — one user who both owns a team
        # and created the league). Tests are expected to name any
        # league they create "Test League ..." for this whole block to
        # find it.
        #
        # league_scoring_rules.league_id -> leagues.id — POST /leagues
        # (app/routers/leagues.py) seeds default scoring rules for the
        # real ACTIVE_SEASON (2026), not TEST_SEASON, so the
        # season-scoped league_scoring_rules cleanup above never
        # catches these.
        await conn.execute(
            "DELETE FROM league_scoring_rules WHERE league_id IN (SELECT id FROM leagues WHERE name LIKE 'Test League%')"
        )
        await conn.execute(
            "DELETE FROM league_playoff_settings WHERE league_id IN (SELECT id FROM leagues WHERE name LIKE 'Test League%')"
        )
        # matchups/teams_by_season.league_id -> leagues.id — same shape
        # bug as league_scoring_rules above: a test that generates a
        # real in-app schedule or playoff bracket (app/domain/
        # schedule.py, app/domain/playoffs.py) for a self-serve-created
        # "Test League ..." does so under that endpoint's real
        # ACTIVE_SEASON (POST /leagues always uses it), not TEST_SEASON,
        # so the season-scoped matchups/teams_by_season cleanup above
        # never catches these. playoff_bracket_matchups.team_a_id/
        # team_b_id/winner_team_id -> teams_by_season.id too, so it has
        # to go before teams_by_season here; matchups.playoff_bracket_
        # matchup_id -> playoff_bracket_matchups.id, so matchups goes
        # before that.
        await conn.execute(
            "DELETE FROM matchups WHERE league_id IN (SELECT id FROM leagues WHERE name LIKE 'Test League%')"
        )
        await conn.execute(
            "DELETE FROM playoff_bracket_matchups WHERE league_id IN (SELECT id FROM leagues WHERE name LIKE 'Test League%')"
        )
        await conn.execute(
            "DELETE FROM teams_by_season WHERE league_id IN (SELECT id FROM leagues WHERE name LIKE 'Test League%')"
        )
        await conn.execute(
            "DELETE FROM poll_votes WHERE poll_id IN (SELECT id FROM league_polls WHERE league_id IN "
            "(SELECT id FROM leagues WHERE name LIKE 'Test League%'))"
        )
        await conn.execute(
            "DELETE FROM league_polls WHERE league_id IN (SELECT id FROM leagues WHERE name LIKE 'Test League%')"
        )
        await conn.execute(
            "DELETE FROM league_members WHERE league_id IN (SELECT id FROM leagues WHERE name LIKE 'Test League%')"
        )
        # users.active_league_id -> leagues.id (migration 119d4af5c920) —
        # a user who joined a test league via POST /leagues/{id}/select
        # (or was auto-activated into one, see app/queries/leagues.py's
        # add_member) still points at it here regardless of whether
        # they're one of the 'test-%'-pattern owners/users cleaned up
        # below. Must be cleared before the leagues DELETE below or it
        # FK-violates — same shape of bug this file already guards
        # against for league_members/league_scoring_rules just above.
        await conn.execute(
            "UPDATE users SET active_league_id = NULL WHERE active_league_id IN "
            "(SELECT id FROM leagues WHERE name LIKE 'Test League%')"
        )
        # conversations.league_id -> leagues.id (migration e47b2a91c5d8) —
        # create_league now seeds a real 'league' + 'commish_corner'
        # conversation for every test league it creates, so these have to
        # go (children before parents, same shape as chat's own cleanup
        # further below) before the leagues DELETE or it FK-violates.
        await conn.execute(
            """
            DELETE FROM message_reactions WHERE message_id IN (
                SELECT id FROM messages WHERE conversation_id IN (
                    SELECT id FROM conversations WHERE league_id IN
                    (SELECT id FROM leagues WHERE name LIKE 'Test League%')
                )
            )
            """
        )
        await conn.execute(
            """
            DELETE FROM message_mentions WHERE message_id IN (
                SELECT id FROM messages WHERE conversation_id IN (
                    SELECT id FROM conversations WHERE league_id IN
                    (SELECT id FROM leagues WHERE name LIKE 'Test League%')
                )
            )
            """
        )
        await conn.execute(
            """
            DELETE FROM messages WHERE conversation_id IN (
                SELECT id FROM conversations WHERE league_id IN
                (SELECT id FROM leagues WHERE name LIKE 'Test League%')
            )
            """
        )
        await conn.execute(
            """
            DELETE FROM conversation_participants WHERE conversation_id IN (
                SELECT id FROM conversations WHERE league_id IN
                (SELECT id FROM leagues WHERE name LIKE 'Test League%')
            )
            """
        )
        # A test league's watch party rooms point at its conversations.
        await conn.execute(
            "DELETE FROM watch_party_rooms WHERE league_id IN (SELECT id FROM leagues WHERE name LIKE 'Test League%')"
        )
        await conn.execute(
            "DELETE FROM conversations WHERE league_id IN (SELECT id FROM leagues WHERE name LIKE 'Test League%')"
        )
        # keeper_selections.league_id -> leagues.id — the owner_id-scoped
        # sweep further down (for owners.espn_member_id LIKE 'test-%')
        # doesn't catch a selection tied to a league created by this
        # fixture but seeded for a non-"test-%"-prefixed owner (e.g. a
        # real-shaped owner from _seed_league_owner-style helpers), which
        # otherwise leaves an orphaned row blocking the DELETE FROM
        # leagues below with a real FK violation.
        await conn.execute(
            "DELETE FROM keeper_selections WHERE league_id IN (SELECT id FROM leagues WHERE name LIKE 'Test League%')"
        )
        # league_espn_connections.league_id -> leagues.id is ON DELETE
        # CASCADE (migration 0abe0690feb3) — this DELETE is redundant
        # with that cascade, kept anyway for the same explicit-not-
        # implicit reasoning every other line here already follows.
        await conn.execute(
            "DELETE FROM league_espn_connections WHERE league_id IN "
            "(SELECT id FROM leagues WHERE name LIKE 'Test League%')"
        )
        await conn.execute(
            "DELETE FROM analytics_events WHERE league_id IN "
            "(SELECT id FROM leagues WHERE name LIKE 'Test League%')"
        )
        # A new league stages its format's roster shape and (for a
        # keeper league) its keeper rules for the ACTIVE season, not
        # TEST_SEASON (league formats, 2026-10) — clear them by league.
        for table in ("league_keeper_rules", "league_roster_slots_settings"):
            await conn.execute(
                f"DELETE FROM {table} WHERE league_id IN (SELECT id FROM leagues WHERE name LIKE 'Test League%')"
            )
        await conn.execute("DELETE FROM leagues WHERE name LIKE 'Test League%'")
        # owner_users.owner_id -> owners.owner_id, so capture which
        # users are linked to test owners *before* deleting those
        # owners, then delete the users afterward — deleting users
        # first would violate the FK.
        linked_user_ids = [
            r["user_id"]
            for r in await conn.fetch(
                "SELECT ou.user_id FROM owner_users ou JOIN owners o ON o.owner_id = ou.owner_id "
                "WHERE o.espn_member_id LIKE 'test-%'"
            )
        ]
        # analytics_events.owner_id -> owners.owner_id (2026-09 admin
        # dashboard, page_view_events' successor) — same "goes before
        # the owners DELETE" requirement as every other owner_id-
        # referencing table cleaned up here.
        await conn.execute(
            "DELETE FROM analytics_events WHERE owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        # owner_users.owner_id -> owners.owner_id and
        # co_owner_invites.owner_id -> owners.owner_id (2026-09-22
        # co-owner invites) — both must go before the owners DELETE
        # below or it FK-violates.
        await conn.execute(
            "DELETE FROM owner_users WHERE owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        await conn.execute(
            "DELETE FROM co_owner_invites WHERE owner_id IN (SELECT owner_id FROM owners WHERE espn_member_id LIKE 'test-%')"
        )
        await conn.execute("DELETE FROM owners WHERE espn_member_id LIKE 'test-%'")
        # A shared login's split-off teams get "split:<league>:<team>" owners.
        await conn.execute(
            "DELETE FROM owners o WHERE o.espn_member_id LIKE 'split:%' "
            "AND NOT EXISTS (SELECT 1 FROM teams_by_season t WHERE t.owner_id = o.owner_id)"
        )
        if linked_user_ids:
            # league_members.user_id -> users.id (Phase 2 of the multi-
            # league migration auto-enrolls every login into the default
            # league — see app/queries/auth.py) — must go before the
            # users DELETE below or it FK-violates. The leagues cleanup
            # above already removed any test-league membership; this
            # catches auto-enrollment into the real default league.
            await conn.execute("DELETE FROM league_members WHERE user_id = ANY($1::int[])", linked_user_ids)
            await conn.execute("DELETE FROM users WHERE id = ANY($1::int[])", linked_user_ids)
        # Teams a test created directly via POST /leagues/{id}/teams. An
        # owner created for a password-signup test user via
        # get_or_create_owner_for_user has no espn_member_id at all
        # (unlike a Discord test owner), so it's invisible to the
        # 'test-%' pattern above — found instead via its linked test
        # user's email. Must run after the teams_by_season cleanup
        # above (which already removed any TEST_SEASON team, so nothing
        # still references these owners) and before the users DELETE
        # below (owner_users.user_id -> users.id).
        test_signup_owner_ids = [
            r["owner_id"]
            for r in await conn.fetch(
                "SELECT ou.owner_id FROM owner_users ou JOIN users u ON u.id = ou.user_id WHERE u.email LIKE 'test-%'"
            )
        ]
        if test_signup_owner_ids:
            # owner_preferences.owner_id -> owners.owner_id — same FK the
            # espn_member_id-pattern cleanup above already handles for
            # Discord-style test owners; this pattern's owners need the
            # same thing or the owners DELETE just below FK-violates.
            await conn.execute(
                "DELETE FROM owner_preferences WHERE owner_id = ANY($1::int[])", test_signup_owner_ids
            )
            await conn.execute(
                "DELETE FROM draft_queue_items WHERE owner_id = ANY($1::int[])", test_signup_owner_ids
            )
            await conn.execute(
                "DELETE FROM draft_room_messages WHERE owner_id = ANY($1::int[])", test_signup_owner_ids
            )
            # Chat v2, same shape as the espn_member_id-pattern cleanup
            # above (lines ~188-205) — a test_signup_owner_ids owner can
            # be a participant in a direct conversation (e.g. with a
            # plain _seed_owner()) that the earlier orphaned-direct-
            # conversation cleanup didn't catch yet, since it ran before
            # this owner's own participant row existed to be checked.
            # Reactions/mentions reference messages, so they go first;
            # conversation_participants references conversations, so it
            # goes last, right before the owners DELETE below.
            await conn.execute(
                "DELETE FROM message_reactions WHERE owner_id = ANY($1::int[])", test_signup_owner_ids
            )
            await conn.execute(
                "DELETE FROM message_mentions WHERE owner_id = ANY($1::int[])", test_signup_owner_ids
            )
            await conn.execute("DELETE FROM messages WHERE owner_id = ANY($1::int[])", test_signup_owner_ids)
            await conn.execute(
                "DELETE FROM conversation_participants WHERE owner_id = ANY($1::int[])", test_signup_owner_ids
            )
            # Same analytics_events FK as the espn_member_id-pattern sweep
            # above — this owner pattern (real signup, no espn_member_id)
            # isn't caught by that one's own WHERE clause.
            await conn.execute(
                "DELETE FROM analytics_events WHERE owner_id = ANY($1::int[])", test_signup_owner_ids
            )
            await conn.execute("DELETE FROM owner_users WHERE owner_id = ANY($1::int[])", test_signup_owner_ids)
            await conn.execute("DELETE FROM co_owner_invites WHERE owner_id = ANY($1::int[])", test_signup_owner_ids)
            await conn.execute("DELETE FROM owners WHERE owner_id = ANY($1::int[])", test_signup_owner_ids)
            # A direct conversation between a test_signup_owner_ids owner
            # and a plain _seed_owner() one is now fully orphaned (both
            # sides just deleted above) — the earlier orphaned-direct-
            # conversation sweep ran before this owner's participant row
            # was gone, so it didn't catch this one. Same shape as that
            # earlier sweep, just re-run for what this block just orphaned.
            await conn.execute(
                "DELETE FROM conversations WHERE type = 'direct' "
                "AND id NOT IN (SELECT conversation_id FROM conversation_participants)"
            )
        # league_members.user_id -> users.id, no ON DELETE CASCADE
        # (migration d7deccb620bb) — a test user can join real
        # DEFAULT_LEAGUE_ID membership directly (bypassing owners
        # entirely, e.g. to exercise a real per-league commissioner
        # check) without ever getting an owners row, so this can't rely
        # on the owner_users-derived linked_user_ids cleanup above.
        # Must run before the users DELETE below or it FK-violates.
        await conn.execute(
            "DELETE FROM league_members WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'test-%')"
        )
        # feedback.user_id -> users.id, a real FK (not the "no cross-
        # cluster FK" convention season-scoped sync tables use) — must
        # also go before the users DELETE below or it FK-violates.
        await conn.execute(
            "DELETE FROM feedback WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'test-%')"
        )
        # lounge_rooms.created_by_user_id -> users.id (migration
        # 73b78b034f05) — Lounge rooms are created directly against a
        # plain make_safe_session_user_id() row (no owner/league
        # involved at all, by design), so this has to be swept by email
        # convention here, before the users DELETE below, or it
        # FK-violates.
        await conn.execute(
            "DELETE FROM lounge_rooms WHERE created_by_user_id IN (SELECT id FROM users WHERE email LIKE 'test-%')"
        )
        # Phase 5 password-signup test users have no owners row at all
        # (see app/queries/auth.py's create_user_with_password) — not
        # covered by the owner-linked cleanup above, so cleaned up
        # separately by email convention.
        await conn.execute("DELETE FROM users WHERE email LIKE 'test-%'")
        # players has no season/owner column (it's a global Sleeper-sourced
        # reference table, not per-season) — test rows use a 'test-%'
        # sleeper_player_id prefix, same convention as owners.espn_member_id.
        # player_injury_status/live_injury_status reference players
        # (migrations f3a9c1e5b7d2, c4d1e7a9b2f3) — must go first.
        await conn.execute("DELETE FROM player_injury_status WHERE sleeper_player_id LIKE 'test-%'")
        await conn.execute("DELETE FROM live_injury_status WHERE sleeper_player_id LIKE 'test-%'")
        await conn.execute("DELETE FROM players WHERE sleeper_player_id LIKE 'test-%'")


@pytest.fixture
def espn_config(monkeypatch):
    monkeypatch.setenv("ESPN_LEAGUE_ID", "12345")
    monkeypatch.setenv("ESPN_S2", "fake")
    monkeypatch.setenv("ESPN_SWID", "fake")
    monkeypatch.setenv("ACTIVE_SEASON", str(TEST_SEASON))
    return ESPNConfig()
