"""
Game-day inactives (2026-10), like ESPN's: NFL teams name their
inactive players 90 minutes before kickoff. Two pushes come out of it:
anyone who has one of them in their starting lineup gets "🚫 Puka Nacua
is INACTIVE", and everyone gets one roundup per game window of the big
names sitting out (2026-11-29, like ESPN's "Early-game inactives"),
sent once every game in the window has its lists, and by an hour before
kickoff at the latest.

Source: ESPN's public per-game rosters (sports.core.api.espn.com
…/competitors/{team}/roster), where inactive players come back with
didNotPlay = true. Checked every game_alerts tick (app/scheduler.py)
from 88 minutes before each kickoff until kickoff; once a game is
underway didNotPlay also covers active players who haven't got in yet.

ESPN's roster over-flags, though (2026-12-14, PIT @ JAX: 20 didNotPlay
from 84 minutes out to kickoff, 15 really inactive — Bhayshul Tuten was
called inactive and played; same for Brock Bowers on 12-13, minutes
after ESPN's own "he's playing" push). So a player also has to be not
ACTIVE in ESPN's fantasy player feed (public, no login), which ESPN
flips from Questionable to ACTIVE when the lists post — the same signal
behind ESPN's "playing" alert. If that feed can't be read, nobody is
called inactive this tick.

Each player alerts once per team per week (notification_once), and not
at all when the pre-kickoff "listed Out" alert already went out for him
(app/notifications/game_alerts.py).

Before the real lists post, ESPN's roster can mark a dozen players
didNotPlay (2026-11-08: Breece Hall, Garrett Wilson and Cade Klubnik
among 12 Jets, 98 minutes before kickoff, all of them playing). So
nothing is read before the 90-minute mark, and only a player who was
already on the injury report (Questionable, Doubtful…) counts: a
healthy player scratched is rare, and exactly what that noise looks
like. Real lists run longer than the 7 a 53-man roster implies (11 and
12 for NO @ CIN on 2026-11-29, Tee Higgins among them); a cap of 9 used
to throw those out, so the cap now only catches a whole-roster dump.
"""
import json
import logging
from datetime import datetime, timedelta, timezone

import httpx

from app import tv_live
from app.notifications import dispatcher, formatter
from app.notifications.game_alerts import BENCHED, EASTERN, _kickoff_label, claim_once
from app.queries import owner_preferences as preferences_queries
from app.providers.espn_http import espn_client

logger = logging.getLogger(__name__)

FANTASY_PLAYERS = "https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/{season}/segments/0/leaguedefaults/3"
CORE = "https://sports.core.api.espn.com/v2/sports/football/leagues/nfl/events/{event}/competitions/{event}"
WINDOW_BEFORE = timedelta(minutes=88)
# A team's real inactive list is several players; fewer usually means
# ESPN hasn't posted it yet, so keep polling that game.
FULL_LIST = 3
# More than this is ESPN marking most of a roster, not a real list.
MAX_LIST = 20
# The roundup: a "big name" is a skill player in Sleeper's top 150, and
# it goes out by an hour before kickoff with whatever lists are in.
BIG_NAME_RANK = 150
BIG_NAME_POSITIONS = ["QB", "RB", "WR", "TE"]
DIGEST_BY = timedelta(minutes=60)

# event id -> (inactive ESPN ids, teams with a full list), the latest read.
_lists: dict[str, tuple[list[int], int]] = {}


def _reset_for_tests() -> None:
    _lists.clear()


def _start(game: dict) -> datetime | None:
    try:
        return datetime.fromisoformat((game.get("date") or "").replace("Z", "+00:00"))
    except ValueError:
        return None


def games_in_window(games: list[dict], now: datetime) -> list[dict]:
    out = []
    for g in games:
        start = _start(g)
        if start is not None and g.get("state") == "pre" and timedelta(0) < start - now <= WINDOW_BEFORE:
            out.append(g)
    return out


def window_key(start: datetime) -> str:
    """Games kicking off in the same hour are one window (1:00, or 4:05
    and 4:25 ET)."""
    return start.astimezone(timezone.utc).strftime("%Y-%m-%dT%H")


def window_label(start: datetime) -> str:
    t = start.astimezone(EASTERN)
    if t.hour >= 19:
        return {0: "Monday night", 3: "Thursday night", 6: "Sunday night"}.get(t.weekday(), "Prime-time")
    if t.hour < 12:
        return "Morning-game"
    return "Early-game" if t.hour < 15 else "Late-game"


async def fetch_inactive_espn_ids(client: httpx.AsyncClient, event_id: str) -> tuple[list[int], int]:
    """(ESPN athlete ids marked inactive, how many teams had a full list)."""
    competitors = (await client.get(f"{CORE.format(event=event_id)}/competitors")).json()
    inactive: list[int] = []
    full_teams = 0
    for item in competitors.get("items", []):
        ref = (item.get("$ref") or "").split("?")[0]
        if not ref:
            continue
        roster = (await client.get(f"{ref}/roster")).json()
        team_inactive = [int(e["playerId"]) for e in roster.get("entries", []) if e.get("didNotPlay") is True and e.get("playerId")]
        if len(team_inactive) > MAX_LIST:
            logger.info("Inactives: ignoring %d didNotPlay for %s (not a real list yet)", len(team_inactive), ref)
            continue
        if len(team_inactive) >= FULL_LIST:
            full_teams += 1
        inactive += team_inactive
    return inactive, full_teams


async def fantasy_statuses(client: httpx.AsyncClient, season: int, espn_ids: list[int]) -> dict[int, str]:
    """ESPN fantasy's injuryStatus for these players ("ACTIVE", "OUT",
    "QUESTIONABLE"…). Raises if the feed can't be read."""
    if not espn_ids:
        return {}
    res = await client.get(
        FANTASY_PLAYERS.format(season=season),
        params={"view": "kona_player_info"},
        headers={"X-Fantasy-Filter": json.dumps({"players": {"filterIds": {"value": espn_ids}}})},
    )
    res.raise_for_status()
    out = {}
    for p in res.json().get("players", []):
        pl = p.get("player") or {}
        if pl.get("id") is not None:
            out[int(pl["id"])] = (pl.get("injuryStatus") or "").upper()
    return out


async def confirmed_inactive(client: httpx.AsyncClient, season: int, espn_ids: list[int]) -> list[int]:
    """The roster's didNotPlay ids, minus anyone ESPN fantasy has ACTIVE."""
    statuses = await fantasy_statuses(client, season, espn_ids)
    return [i for i in espn_ids if statuses.get(i) != "ACTIVE"]


async def notify_inactive_starters(conn, season: int, week: int, espn_ids: list[int], kickoff: str) -> int:
    if not espn_ids:
        return 0
    rows = await conn.fetch(
        """
        SELECT cr.team_id, cr.lineup_slot, t.owner_id, t.league_id, t.team_name, p.full_name, p.sleeper_player_id, p.injury_status
        FROM players p
        JOIN current_rosters cr ON cr.sleeper_player_id = p.sleeper_player_id AND cr.season = $1
        JOIN teams_by_season t ON t.id = cr.team_id
        WHERE p.espn_player_id = ANY($2::bigint[])
        """,
        season, espn_ids,
    )
    sent = 0
    for r in rows:
        if r["lineup_slot"] in BENCHED or r["owner_id"] is None:
            continue
        if not r["injury_status"]:
            continue  # healthy all week: more likely ESPN noise than a scratch
        pregame_key = f"pregame-{r['league_id']}-{season}-{week}-{r['team_id']}-{r['sleeper_player_id']}"
        if await conn.fetchval("SELECT 1 FROM notification_once WHERE key = $1", pregame_key):
            continue  # already told "he's listed Out"
        key = f"inactive-{r['league_id']}-{season}-{week}-{r['team_id']}-{r['sleeper_player_id']}"
        if not await claim_once(conn, key):
            continue
        # Paired TVs in the league put it on screen too (whatever the push settings).
        tv_live.send_inactive(r["league_id"], r["full_name"], r.get("team_name") or "", kickoff)
        prefs = await preferences_queries.get_preferences(conn, r["owner_id"])
        if prefs["push_enabled"] and prefs.get("notify_injuries", True):
            await dispatcher.send_to_owner(
                conn, r["owner_id"], dispatcher.in_league(formatter.inactive_starter(r["full_name"], kickoff, key), r["league_id"]),
            )
            sent += 1
    return sent


async def send_digest(conn, season: int, week: int, key: str, label: str, espn_ids: list[int], kickoff: datetime) -> int:
    """The window's roundup to everyone with injury alerts on, once. A
    league set to Muted (or everything muted) keeps it quiet; "My team"
    gets it only when one of their starters is on it."""
    players = [
        dict(r)
        for r in await conn.fetch(
            """
            SELECT sleeper_player_id, full_name, position, pro_team FROM players
            WHERE espn_player_id = ANY($1::bigint[]) AND injury_status IS NOT NULL
              AND search_rank <= $2 AND position = ANY($3::text[])
            ORDER BY search_rank
            """,
            espn_ids, BIG_NAME_RANK, BIG_NAME_POSITIONS,
        )
    ]
    if not players or not await claim_once(conn, f"inactives-digest-{season}-{week}-{key}"):
        return 0
    ids = [p["sleeper_player_id"] for p in players]
    owners = await conn.fetch(
        """
        SELECT t.owner_id,
               COALESCE(array_agg(DISTINCT t.league_id) FILTER (WHERE t.league_id IS NOT NULL), '{}') AS league_ids,
               COALESCE(array_agg(DISTINCT cr.sleeper_player_id)
                        FILTER (WHERE cr.sleeper_player_id = ANY($2::text[]) AND NOT cr.lineup_slot = ANY($3::text[])), '{}') AS starting
        FROM teams_by_season t
        LEFT JOIN current_rosters cr ON cr.team_id = t.id AND cr.season = t.season
        WHERE t.season = $1 AND t.owner_id IS NOT NULL
        GROUP BY t.owner_id
        """,
        season, ids, list(BENCHED),
    )
    tag = f"inactives-{season}-{week}-{key}"
    sent = 0
    for o in owners:
        try:
            prefs = await preferences_queries.get_preferences(conn, o["owner_id"])
            if not (prefs["push_enabled"] and prefs.get("notify_injuries", True)):
                continue
            starting = set(o["starting"])
            payload = formatter.inactives_digest(label, players, starting, tag, kickoff.isoformat())
            if await dispatcher.send_to_owner(conn, o["owner_id"], dispatcher.in_leagues(payload, list(o["league_ids"]), league_wide=not starting)):
                sent += 1
        except Exception:
            logger.exception("Inactives roundup failed (owner=%s)", o["owner_id"])
    logger.warning("Inactives roundup %s: %d players, %d owners reached", key, len(players), sent)
    return sent


async def _digests(pool, season: int, week: int, games: list[dict], now: datetime) -> int:
    windows: dict[str, list[tuple[str, datetime]]] = {}
    for g in games:
        start = _start(g)
        if start is not None and g.get("state") == "pre" and start > now:
            windows.setdefault(window_key(start), []).append((str(g.get("id")), start))
    sent = 0
    for key, members in windows.items():
        first = min(start for _, start in members)
        if first - now > WINDOW_BEFORE:
            continue
        read = [_lists[gid] for gid, _ in members if gid in _lists]
        all_in = len(read) == len(members) and all(full >= 2 for _, full in read)
        if not read or not (all_in or first - now <= DIGEST_BY):
            continue
        espn_ids = sorted({i for ids, _ in read for i in ids})
        async with pool.acquire() as conn:
            sent += await send_digest(conn, season, week, key, window_label(first), espn_ids, first)
    return sent


async def check_inactives(pool, season: int, week: int, games: list[dict], now: datetime | None = None) -> int:
    now = now or datetime.now(timezone.utc)
    window = games_in_window(games, now)
    sent = 0
    if not window:
        return sent
    async with espn_client() as client:
        for g in window:
            event_id = str(g.get("id"))
            try:
                espn_ids, full_teams = await fetch_inactive_espn_ids(client, event_id)
                flagged = len(espn_ids)
                espn_ids = await confirmed_inactive(client, season, espn_ids)
            except Exception:
                logger.warning("Inactives fetch failed for event %s", event_id, exc_info=True)
                continue
            # WARNING so it reaches Railway's logs (our INFO doesn't), to
            # see when ESPN posts the lists.
            logger.warning(
                "Inactives check event=%s (%s @ %s) kickoff_in=%s flagged=%d inactive=%d full_teams=%d",
                event_id, g.get("away_team"), g.get("home_team"), _start(g) - now, flagged, len(espn_ids), full_teams,
            )
            _lists[event_id] = (espn_ids, full_teams)
            async with pool.acquire() as conn:
                sent += await notify_inactive_starters(conn, season, week, espn_ids, _kickoff_label(g["date"]))
    try:
        sent += await _digests(pool, season, week, games, now)
    except Exception:
        logger.exception("Inactives roundup failed")
    return sent
