"""
The lock-screen and Dynamic Island live score (iOS Live Activities,
2026-10), kept current from the server so it updates while the phone is
locked and the app is closed.

Every tick (app/scheduler.py's live_activity job):
- each running Live Activity gets the owner's matchup rebuilt with the
  same build_your_week the app's Home uses, and a push only when what it
  shows changed. A final matchup gets an "end" that leaves the result up
  for an hour; a Live Activity left over from another matchup is ended.
- while NFL games are live, a device with a push-to-start token whose
  matchup is underway, and that has no Live Activity running for it,
  gets one started remotely — once per matchup.
- while NFL games are live, iOS devices get a silent push every 15
  minutes so the app can refresh the home-screen widget in the
  background (iOS decides whether it actually runs).

The props match mobile/src/widgets/MatchupActivity.tsx's
MatchupActivityProps — change the two together.
"""
import json
import logging
import time
from datetime import datetime, timezone

from app.config import _require
from app.domain.your_week import build_your_week
from app.notifications import apns_client
from app.providers.nfl_scoreboard import get_nfl_scoreboard, is_nfl_game_live
from app.queries import live_activities as queries
from app.queries import native_push_tokens as native_queries

logger = logging.getLogger(__name__)

ACTIVITY_NAME = "MatchupActivity"
# Never push the same Live Activity more often than this, however fast
# scores move — Apple throttles Live Activity pushes per app.
MIN_SECONDS_BETWEEN_UPDATES = 10
# A finished matchup stays on the lock screen this long.
FINAL_DISMISS_SECONDS = 3600
WIDGET_REFRESH_SECONDS = 15 * 60

_last_widget_refresh = 0.0

# A touchdown by one of your starters (app/notifications/fantasy_events.py
# reports it): shown as the Live Activity's latest play, and for the first
# MOMENT_SECONDS as the TOUCHDOWN moment — the update carries an alert, so
# the Dynamic Island pops open for a few seconds. Kept in memory: the
# live sync and this tick run in the same process.
MOMENT_SECONDS = 45
LAST_PLAY_SECONDS = 2 * 3600
_moments: dict[tuple[int, int], dict] = {}
# Token ids that already got the alert for their owner's latest moment.
_alerted: dict[int, float] = {}


def record_touchdown(owner_id: int, league_id: int, player_name: str, points: float | None) -> None:
    _moments[(owner_id, league_id)] = {
        "player": player_name,
        "points": round(points, 1) if points is not None else None,
        "at": time.time(),
    }


def _initials(name: str | None) -> str:
    words = [w for w in (name or "").replace("'", "").split() if w[:1].isalnum()]
    return "".join(w[0] for w in words[:2]).upper() or "?"


def props_for(week: dict | None) -> dict | None:
    """A matchup for the lock screen, or None when there isn't one this
    week. Mirrors mobile/src/lib/homeWidget.ts's widgetPropsFor."""
    m = (week or {}).get("matchup")
    if not week or not m:
        return None
    my_left = m["my_yet_to_play"] + m["my_in_play"]
    opp_left = m["opponent_yet_to_play"] + m["opponent_in_play"]
    if not m["started"]:
        state = "pre"
    elif m["my_in_play"] + m["opponent_in_play"] > 0:
        state = "live"
    elif my_left + opp_left == 0:
        state = "final"
    else:
        state = "between"
    # A playoff game that spans weeks (app/domain/playoff_game.py) shows
    # the combined score big and the game's projection — the user's call,
    # 2026-12-15 — with this week's score on the side.
    pg = m.get("playoff_game") if (m.get("playoff_game") or {}).get("legs", 1) > 1 else None
    return {
        "state": state,
        "week": week.get("week"),
        "round": f"{pg['label']} · Wk {pg['leg']} of {pg['legs']}" if pg and pg.get("leg") else None,
        "myName": week["team_name"],
        "oppName": m["opponent_team_name"] or "Opponent",
        "myScore": round((pg["my_total"] if pg else m["my_score"]) or 0, 1),
        "oppScore": round((pg["opponent_total"] if pg else m["opponent_score"]) or 0, 1),
        "myWeekScore": round(m["my_score"] or 0, 1) if pg and pg.get("leg", 1) > 1 else None,
        "oppWeekScore": round(m["opponent_score"] or 0, 1) if pg and pg.get("leg", 1) > 1 else None,
        "myProjected": round((pg["my_projected_total"] if pg else m["my_projected_total"]) or 0, 1),
        "oppProjected": round((pg["opponent_projected_total"] if pg else m["opponent_projected_total"]) or 0, 1),
        "myLeft": my_left,
        "oppLeft": opp_left,
        "winProbability": round(m["win_probability"]) if m["win_probability"] is not None else None,
        "matchupId": m["matchup_id"],
        # Logos live on the phone as logo-<team id>.png in its widgets
        # folder (mobile/src/lib/widgetAssets.ts); initials stand in until then.
        "myTeamId": week.get("team_id"),
        "oppTeamId": m.get("opponent_team_id"),
        # The owner's initials, like every avatar in the app — only when
        # there's no picture: they sit behind the logo, and a see-through
        # logo would show them.
        "myInitials": "" if m.get("my_logo_url") else _initials(m.get("my_owner_name") or week["team_name"]),
        "oppInitials": "" if m.get("opponent_logo_url") else _initials(m.get("opponent_owner_name") or m["opponent_team_name"]),
    }


# ActivityKit caps a push at 4 KB, so a phone pages through at most this
# many leagues.
MAX_PAGES = 5
# Only what MatchupActivity.tsx draws goes into each page.
_PAGE_KEYS = (
    "leagueId", "leagueName", "state", "week", "round", "myName", "oppName", "myScore", "oppScore",
    "myWeekScore", "oppWeekScore", "myProjected", "oppProjected", "myLeft", "oppLeft", "winProbability",
    "matchupId", "myTeamId", "oppTeamId", "myInitials", "oppInitials",
)


def paged(pages: list[dict], league_id: int | None, can_page: bool = True) -> dict | None:
    """The Live Activity's props with every league as a page (2026-12-15,
    a league member's ask: flip between leagues on the Lock Screen). The
    top level is the page showing — `page` is its index, the one the
    phone's "Next" button turns (natively, in expo-widgets'
    LiveActivityPager; mobile/patches) — so a layout that knows nothing of
    pages still shows it. `league_id` is the league the activity follows;
    when it has no page, the first league with a game on. A phone whose
    build can't turn pages (can_page False) gets just the one showing."""
    if not pages:
        return None
    index = next((i for i, p in enumerate(pages) if p["leagueId"] == league_id), None)
    if index is None:
        index = next((i for i, p in enumerate(pages) if p["state"] == "live"), 0)
    return {
        **pages[index],
        "page": index,
        "pages": [{k: p.get(k) for k in _PAGE_KEYS} for p in pages] if len(pages) > 1 and can_page else None,
    }


def _with_device_and_moment(props: dict, row, owner_id: int, league_id: int) -> tuple[dict, dict | None]:
    """Adds this phone's logo folder, and the latest touchdown. Returns
    the props and, when the moment is fresh and this Live Activity hasn't
    been alerted for it yet, the alert to send with them."""
    out = {**props, "logoDir": row["asset_dir"], "lastPlay": None, "moment": None}
    moment = _moments.get((owner_id, league_id))
    alert = None
    if moment and time.time() - moment["at"] < LAST_PLAY_SECONDS:
        pts = f" +{moment['points']}" if moment["points"] else ""
        out["lastPlay"] = f"{moment['player']} TD{pts}"
        if time.time() - moment["at"] < MOMENT_SECONDS:
            out["moment"] = "td"
            if _alerted.get(row["id"]) != moment["at"]:
                _alerted[row["id"]] = moment["at"]
                alert = {"title": f"TOUCHDOWN · {moment['player']}", "body": f"{props['myName']} {props['myScore']} – {props['oppScore']}"}
    return out, alert


def _content_state(props: dict) -> dict:
    stamped = {**props, "updatedAt": int(time.time() * 1000)}
    return {"name": ACTIVITY_NAME, "props": json.dumps(stamped, separators=(",", ":"))}


def _comparable(props: dict) -> str:
    return json.dumps(props, sort_keys=True, separators=(",", ":"))


def _alert_for_start(props: dict) -> dict:
    title = f"Week {props['week']} is live" if props.get("week") else "Your matchup is live"
    if props.get("round"):
        title = f"{props['round']} is live"
    if props.get("leagueName"):
        title = f"{props['leagueName']} · {title}"
    return {
        "title": title,
        "body": f"{props['myName']} vs {props['oppName']}",
    }


async def run_tick(pool) -> dict:
    """One pass; returns counts for the logs and tests."""
    global _last_widget_refresh
    counts = {"updated": 0, "ended": 0, "started": 0, "widget_refreshes": 0}
    async with pool.acquire() as conn:
        activities = await queries.list_active(conn, "activity")
        starts = await queries.list_active(conn, "start")

    nfl_live = None

    async def games_live() -> bool:
        nonlocal nfl_live
        if nfl_live is None:
            try:
                nfl_live = is_nfl_game_live(await get_nfl_scoreboard())
            except Exception:
                logger.warning("Live Activity tick couldn't read the NFL scoreboard", exc_info=True)
                nfl_live = False
        return nfl_live

    if not activities and not starts and not await games_live():
        return counts

    season = int(_require("ACTIVE_SEASON"))
    weeks: dict[tuple[int, int], dict | None] = {}
    league_names: dict[int, str] = {}

    async def named(props: dict | None, league_id: int) -> dict | None:
        # One Live Activity per league (2026-12-15): each says which.
        if props is None:
            return None
        if league_id not in league_names:
            async with pool.acquire() as conn:
                league_names[league_id] = await conn.fetchval("SELECT name FROM leagues WHERE id = $1", league_id) or ""
        return {**props, "leagueName": league_names[league_id] or None}

    async def week_for(owner_id: int, league_id: int):
        key = (owner_id, league_id)
        if key not in weeks:
            async with pool.acquire() as conn:
                try:
                    weeks[key] = await build_your_week(conn, owner_id, season, league_id)
                except Exception:
                    logger.warning("Live Activity tick couldn't build owner_id=%s's week", owner_id, exc_info=True)
                    weeks[key] = None
        return weeks[key]

    owner_pages: dict[int, list[dict]] = {}

    async def pages_for(owner_id: int, fallback_league: int) -> list[dict]:
        """One page per league with a matchup this week (2026-12-15)."""
        if owner_id not in owner_pages:
            async with pool.acquire() as conn:
                league_ids = await queries.owner_league_ids(conn, owner_id, season) or [fallback_league]
            pages = []
            for league_id in league_ids:
                props = await named(props_for(await week_for(owner_id, league_id)), league_id)
                if props is not None:
                    pages.append({**props, "leagueId": league_id})
            owner_pages[owner_id] = pages[:MAX_PAGES]
        return owner_pages[owner_id]

    paging: dict[tuple[int, str], bool] = {}

    async def can_page(row) -> bool:
        key = (row["owner_id"], row["device_id"])
        if key not in paging:
            async with pool.acquire() as conn:
                paging[key] = await queries.device_can_page(conn, row["owner_id"], row["device_id"])
        return paging[key]

    now = datetime.now(timezone.utc)
    for row in activities:
        pages = await pages_for(row["owner_id"], row["league_id"])
        props = paged(pages, row["league_id"], await can_page(row))
        alert = None
        if props is not None:
            props, alert = _with_device_and_moment(props, row, row["owner_id"], props["leagueId"])
        if props is None:
            aps = {"timestamp": int(time.time()), "event": "end", "dismissal-date": int(time.time())}
            if row["last_props"]:
                aps["content-state"] = {"name": ACTIVITY_NAME, "props": row["last_props"]}
            await _send(pool, row, aps, priority=5)
            async with pool.acquire() as conn:
                await queries.deactivate_token(conn, row["id"])
            counts["ended"] += 1
            continue
        if props["leagueId"] != row["league_id"] or props["matchupId"] != row["matchup_id"]:
            # Last week's game rolled over, or the page it followed is gone.
            async with pool.acquire() as conn:
                await queries.set_following(conn, row["id"], props["leagueId"], props["matchupId"])

        comparable = _comparable(props)
        if all(p["state"] == "final" for p in pages):
            aps = {
                "timestamp": int(time.time()),
                "event": "end",
                "content-state": _content_state(props),
                "dismissal-date": int(time.time()) + FINAL_DISMISS_SECONDS,
            }
            await _send(pool, row, aps, priority=10)
            async with pool.acquire() as conn:
                await queries.deactivate_token(conn, row["id"])
            counts["ended"] += 1
            continue

        if comparable == row["last_props"]:
            continue
        recent = row["last_sent_at"] is not None and (now - row["last_sent_at"]).total_seconds() < MIN_SECONDS_BETWEEN_UPDATES
        if recent and alert is None:
            continue
        aps = {"timestamp": int(time.time()), "event": "update", "content-state": _content_state(props)}
        if alert is not None:
            # An alert makes iOS show the expanded Dynamic Island (and the
            # Lock Screen banner) for a moment: the TOUCHDOWN view.
            aps["alert"] = {**alert, "sound": "default"}
        # Live scoring is worth an immediate update; anything else can wait for a cheaper slot.
        live_now = any(p["state"] == "live" for p in pages)
        if await _send(pool, row, aps, priority=10 if live_now else 5):
            async with pool.acquire() as conn:
                await queries.record_sent(conn, row["id"], comparable)
            counts["updated"] += 1

    if starts and await games_live():
        for row in starts:
            # One Live Activity per phone, with a page for each league
            # (2026-12-15), opened on the first league with a game on.
            pages = await pages_for(row["owner_id"], row["league_id"])
            first_live = next((p for p in pages if p["state"] == "live"), None)
            if first_live is None:
                continue
            props = paged(pages, first_live["leagueId"], await can_page(row))
            props, _ = _with_device_and_moment(props, row, row["owner_id"], props["leagueId"])
            async with pool.acquire() as conn:
                if await queries.has_active_activity_on_device(conn, row["owner_id"], row["device_id"]):
                    continue
                if await queries.remote_start_pending(conn, row["owner_id"]):
                    continue
                if not await queries.claim_remote_start(conn, row["owner_id"], props["matchupId"]):
                    continue
            aps = {
                "timestamp": int(time.time()),
                "event": "start",
                "attributes-type": "LiveActivityAttributes",
                "attributes": {},
                "content-state": _content_state(props),
                "alert": _alert_for_start(props),
            }
            if await _send(pool, row, aps, priority=10):
                counts["started"] += 1

    if await games_live() and time.time() - _last_widget_refresh >= WIDGET_REFRESH_SECONDS:
        _last_widget_refresh = time.time()
        async with pool.acquire() as conn:
            devices = await native_queries.list_active_ios_registrations(conn)
        for device in devices:
            try:
                _, gone = await apns_client.send_background_refresh(device["push_token"], {"type": "widget_refresh"})
            except Exception:
                logger.warning("Widget refresh push failed", exc_info=True)
                continue
            if gone:
                async with pool.acquire() as conn:
                    await native_queries.deactivate_registration(conn, device["owner_id"], device["device_id"])
            counts["widget_refreshes"] += 1

    return counts


async def _send(pool, row, aps: dict, priority: int) -> bool:
    try:
        delivered, gone = await apns_client.send_live_activity(row["token"], aps, priority=priority)
    except Exception:
        logger.warning("Live Activity push to token id=%s failed", row["id"], exc_info=True)
        return False
    if gone:
        async with pool.acquire() as conn:
            await queries.deactivate_token(conn, row["id"])
    return delivered
