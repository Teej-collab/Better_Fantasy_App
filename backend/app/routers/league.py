"""
Read-only views: teams, standings, matchups, rosters, rivalries.

Every endpoint here requires a real signed-in session AND real active-
league membership (via require_league_access) — this used to be "no
auth at all," a real, confirmed vulnerability (2026-09 audit): any
signed-in account, including one that had never joined any league,
could read this league's full standings/rosters/rivalries. That was a
defensible-at-the-time assumption back when this was a single, closed,
Discord-invite-only league with no self-serve signup — it silently
stopped being true once email/Discord/Google self-serve signup and
multi-league support shipped. See app/auth/league_context.py's
require_league_access docstring for the full story.

/seasons and /seasons/{season}/current-week are the two exceptions,
left ungated: a list of synced season years and "what NFL week is it"
carry no league-private information (no team/owner/score/roster data),
so gating them would just add friction to genuinely non-sensitive
lookups without closing any real exposure.
"""
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from app.auth.league_context import optional_session_payload, require_league_access, resolve_active_league_id
from app.db import get_pool
from app.domain import clinch as clinch_domain
from app.domain import playoff_live
from app.domain import playoff_paths as playoff_paths_domain
from app.domain import playoff_scenarios
from app.domain import league_activity as league_activity_domain
from app.domain import league_hub
from app.domain.headshots import headshot_url
from app.domain.league_ticker import get_week_ticker_data
from app.domain.matchup_context import build_matchup_detail, build_week_matchup_context
from app.domain.records import get_record_book
from app.domain import playoff_odds as playoff_odds_domain
from app.domain import playoffs
from app.domain import power_rankings
from app.domain import waivers
from app.domain import win_prob_history
from app.domain.nfl_schedule import schedule_lookup_by_pro_team
from app.providers.nfl_scoreboard import get_week_scoreboard
from app.queries import league as queries

logger = logging.getLogger(__name__)

router = APIRouter(tags=["league"])


@router.get("/seasons")
async def seasons(request: Request, pool=Depends(get_pool)):
    """Your active league's seasons (2026-10-22: every league used to get
    League #1's list). Signed out or not in a league yet: none, never
    another league's (2026-10-28)."""
    async with pool.acquire() as conn:
        league_id = await resolve_active_league_id(conn, optional_session_payload(request))
        if league_id is None:
            return {"seasons": []}
        return {"seasons": await queries.list_seasons(conn, league_id)}


@router.get("/seasons/{season}/current-week")
async def current_week(season: int, pool=Depends(get_pool)):
    async with pool.acquire() as conn:
        week = await queries.get_cached_current_week(conn, season)
    return {"season": season, "current_week": week}


@router.get("/seasons/{season}/teams")
async def teams(season: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    async with pool.acquire() as conn:
        rows = await queries.list_teams(conn, season, league_id)
    return {"teams": [dict(r) for r in rows]}


@router.get("/seasons/{season}/standings")
async def standings(season: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    async with pool.acquire() as conn:
        rows = await queries.get_standings(conn, season, league_id)
        playoff_team_count = await queries.get_playoff_team_count(conn, season, league_id)
        # x / z / * / e, only once mathematically certain (app/domain/
        # clinch.py). Best-effort: standings never fail because of them.
        try:
            clinch = await clinch_domain.get_clinch_marks(conn, season, league_id)
        except Exception:
            logger.warning("Clinch marks failed (season %s, league %s)", season, league_id, exc_info=True)
            clinch = {"marks": {}, "byes": 0, "playoff_team_count": None}
    return {"standings": [dict(r) for r in rows], "playoff_team_count": playoff_team_count, "clinch": clinch}


@router.get("/seasons/{season}/activity")
async def league_activity(
    season: int, limit: int = 30, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    """Trades, waiver pickups, and free-agent adds/drops — see
    app/domain/league_activity.py's own docstring for the two real
    sources this merges and why drops/adds only go back to whenever
    this feature deployed (trades go back further)."""
    async with pool.acquire() as conn:
        items = await league_activity_domain.get_league_activity(conn, season, league_id, limit)
    return {"items": items}


@router.get("/seasons/{season}/league-hub")
async def league_hub_lines(
    season: int, request: Request, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    """Your line from every League section in one call (app/domain/
    league_hub.py) — the website's League rail and front page."""
    from app.auth.league_context import resolve_owner_id

    payload = optional_session_payload(request)
    async with pool.acquire() as conn:
        owner_id = await resolve_owner_id(conn, payload) if payload else None
        return await league_hub.build_league_hub(conn, season, league_id, owner_id)


@router.get("/seasons/{season}/playoffs/bracket")
async def playoff_bracket(season: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    """The real in-app playoff bracket (app/domain/playoffs.py) — empty
    `nodes` before a commissioner has generated one for this season.
    Same trust/visibility reasoning as standings itself: every league
    member can see the bracket, not just the commissioner who
    generates/resolves it (POST /admin/playoffs/generate, /resolve)."""
    async with pool.acquire() as conn:
        nodes = await playoffs.get_bracket_view(conn, season, league_id)
    return {"season": season, "nodes": nodes}


@router.get("/seasons/{season}/playoffs/world")
async def playoff_world(season: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    """The bracket screens' and what-if engine's data (app/domain/
    playoffs.py get_playoff_world): teams, the regular-season schedule,
    the whole bracket spec (winners, 3rd place, the consolation ladder
    and Toilet Bowl) and any real playoff results. `world` is null when
    the league's playoff settings can't make a bracket yet."""
    async with pool.acquire() as conn:
        world = await playoffs.get_playoff_world(conn, season, league_id)
    return {"season": season, "world": world}


@router.get("/seasons/{season}/playoffs/odds")
async def playoff_odds(
    season: int,
    w: str | None = Query(None, max_length=2000),
    team: int | None = None,
    league_id: int = Depends(require_league_access),
    pool=Depends(get_pool),
):
    """Playoff chances from simulating the rest of the season and the
    playoffs (app/domain/playoff_odds.py): every team's playoff, title,
    #1-seed, Toilet Bowl and last-place odds and points per game, for
    reality or a What-If world (`w`, the clients' share format). With
    `team`, also that team's paths: odds by wins left, the next game's
    swing, games to root for, and the points-for tiebreak."""
    async with pool.acquire() as conn:
        odds = await playoff_odds_domain.get_playoff_odds(
            conn, season, league_id, w, team, sims=5000 if w else playoff_odds_domain.DEFAULT_SIMS
        )
    return {"season": season, "odds": odds}


@router.get("/seasons/{season}/playoffs/paths")
async def playoff_paths(season: int, team: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    """Your Path's locks (2026-12-01, app/domain/playoff_paths.py): every
    way `team` gets in this week, as numbered results and, in the last
    week, points-for races; what to root for, from those paths only; and
    the team's proven lines (playoff_scenarios.py), which also cover a bye
    or the 1 seed for a team already in. `paths` is null when nothing can
    be worked out (no week left, a total-points league)."""
    async with pool.acquire() as conn:
        paths = await playoff_paths_domain.get_team_paths(conn, season, league_id, team)
        scenarios = await playoff_scenarios.get_week_scenarios(conn, season, league_id)
    lines = (scenarios or {}).get("teams", {}).get(team)
    return {"season": season, "paths": paths, "lines": lines}


@router.get("/seasons/{season}/playoffs/live")
async def playoff_live_chances(season: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    """The Living Bracket's win chances (app/domain/playoff_live.py): each
    playoff game being played this week, as team A's chance to advance
    over the whole game, earlier weeks' points included."""
    async with pool.acquire() as conn:
        return await playoff_live.get_live_chances(conn, season, league_id)


@router.get("/seasons/{season}/playoffs/projected")
async def projected_playoff_picture(season: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    """"If the season ended today" — round 1's real seeded matchups,
    recomputed live from current standings on every request (see
    app/domain/playoffs.py's get_projected_playoff_picture). `matchups`
    is null once a real bracket has been generated (GET .../bracket
    above takes over from that point) or before there's enough real
    data to project from."""
    async with pool.acquire() as conn:
        matchups = await playoffs.get_projected_playoff_picture(conn, season, league_id)
    return {"season": season, "matchups": matchups}


@router.get("/seasons/{season}/waivers/priority")
async def waiver_priority(
    season: int, week: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    """This week's real waiver order (this league's actual ESPN rule:
    resets each week to inverse order of standings — see app/domain/
    waivers.py) — visible to the whole league, same trust reasoning as
    standings itself, not just the team on top of it."""
    async with pool.acquire() as conn:
        order = await waivers.get_priority_order(conn, season, league_id, week)
    return {"week": week, "priority_order": order}


@router.get("/seasons/{season}/matchups/{matchup_id}/win-prob-history")
async def win_prob_history_route(
    season: int, matchup_id: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    """How a matchup's win % moved through the week, and its turning
    points (app/domain/win_prob_history.py) — home side's view."""
    async with pool.acquire() as conn:
        return await win_prob_history.get_history(conn, league_id, matchup_id)


@router.get("/seasons/{season}/weeks/{week}/matchups")
async def week_matchups(
    season: int, week: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    async with pool.acquire() as conn:
        rows = await queries.list_week_matchups(conn, season, week, league_id)
    return {"matchups": [dict(r) for r in rows]}


@router.get("/seasons/{season}/schedule")
async def season_schedule(season: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    """The whole season week by week (2026-11-08, the app's Schedule):
    each week final, live or upcoming against the league's current week,
    and each team's regular-season record from the weeks that are done.
    An upcoming week's scores are left out (they're placeholders)."""
    async with pool.acquire() as conn:
        current, frozen = await queries.get_week_state(conn, season)
        rows = await queries.list_season_schedule(conn, season, league_id)
    if current is None and rows:
        current = rows[-1]["week"] + 1  # a past season: all of it is done

    def status(week: int) -> str:
        if week < current or week == frozen:
            return "final"
        return "live" if week == current else "upcoming"

    records: dict[int, list[int]] = {}
    weeks: dict[int, dict] = {}
    for r in rows:
        state = status(r["week"])
        week = weeks.setdefault(r["week"], {"week": r["week"], "status": state, "is_playoff": False, "matchups": []})
        week["is_playoff"] = week["is_playoff"] or bool(r["is_playoff"])
        sides = []
        for side in ("home", "away"):
            score = r[f"{side}_score"]
            sides.append({
                "team_id": r[f"{side}_team_id"],
                "team_name": r[f"{side}_team_name"],
                "owner_id": r[f"{side}_owner_id"],
                "owner_name": r[f"{side}_owner_name"],
                "logo_url": r[f"{side}_logo_url"],
                "score": float(score) if score is not None and state != "upcoming" else None,
            })
        home, away = sides
        if state == "final" and not r["is_playoff"] and home["score"] is not None and away["score"] is not None:
            for me, them in ((home, away), (away, home)):
                rec = records.setdefault(me["team_id"], [0, 0, 0])
                rec[0 if me["score"] > them["score"] else 1 if me["score"] < them["score"] else 2] += 1
        week["matchups"].append({"matchup_id": r["matchup_id"], "headline": r["headline"], "is_playoff": bool(r["is_playoff"]), "home": home, "away": away})
    return {
        "season": season,
        "current_week": current,
        "weeks": list(weeks.values()),
        "records": {str(t): f"{w}-{l}" + (f"-{ties}" if ties else "") for t, (w, l, ties) in records.items()},
    }


@router.get("/seasons/{season}/weeks/{week}/matchup-context")
async def week_matchup_context(
    season: int, week: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    """Everything the matchup expand-card needs for every matchup in the
    week, in one call — see app/domain/matchup_context.py."""
    async with pool.acquire() as conn:
        return await build_week_matchup_context(conn, season, week, league_id)


@router.get("/seasons/{season}/weeks/{week}/ticker")
async def week_ticker(
    season: int, week: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    """Lightweight feed for the league scores ticker (as opposed to
    /matchup-context, which is much heavier) — see
    app/domain/league_ticker.py."""
    async with pool.acquire() as conn:
        return await get_week_ticker_data(conn, season, week, league_id)


@router.get("/records")
async def record_book(league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    """All-time record book — top 3 per category, computed live on every
    request (see app/domain/records.py) so a new result shows up here
    the instant it's synced, not on some separate refresh cadence. Not
    season-scoped — spans the league's whole history."""
    async with pool.acquire() as conn:
        return await get_record_book(conn, league_id)


@router.get("/seasons/{season}/weeks/{week}/power-rankings")
async def week_power_rankings(
    season: int, week: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    """This week's power rankings (with luck/SOS alongside, and
    movement vs. last week) — see app/domain/power_rankings.py."""
    async with pool.acquire() as conn:
        return {"rankings": await power_rankings.get_week_power_rankings(conn, season, week, league_id)}


@router.get("/seasons/{season}/power-rankings/latest-week")
async def latest_power_rankings_week(
    season: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    """The most recent week this season that actually has power rankings
    computed — lets the frontend default the "This Week" view to real
    data instead of guessing a week number that might not be synced yet."""
    async with pool.acquire() as conn:
        week = await power_rankings.get_latest_ranked_week(conn, season, league_id)
    return {"week": week}


@router.get("/seasons/{season}/power-rankings/trend")
async def season_power_rankings_trend(
    season: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    async with pool.acquire() as conn:
        return {"teams": await power_rankings.get_season_trend(conn, season, league_id)}


@router.get("/power-rankings/all-time")
async def all_time_power_rankings(league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    """All-time Power Rankings / Luck Index / Strength of Schedule
    leaderboards — same "computed live, not stored" convention as
    /records."""
    async with pool.acquire() as conn:
        return await power_rankings.get_all_time_indices(conn, league_id)


@router.get("/matchups/{matchup_id}")
async def matchup_detail(
    matchup_id: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    """Full matchup detail — box score, win probability, real head-to-
    head, rivalry, streaks, bench crime/clutch-choke callouts, and (once
    app/domain/narrative_engine.py is wired in) the write-up. Same
    per-matchup shape /seasons/{s}/weeks/{w}/matchup-context returns for
    one of its entries — see app/domain/matchup_context.py.

    build_matchup_detail resolves league_id from the matchup row itself
    (a matchup_id could in principle belong to a league other than the
    caller's), so the membership check below is against THAT resolved
    id, not blindly trusted from the URL — a matchup_id from a league
    the caller doesn't belong to 404s rather than leaking whether it
    exists."""
    async with pool.acquire() as conn:
        detail = await build_matchup_detail(conn, matchup_id)
    if detail is None or detail["league_id"] != league_id:
        raise HTTPException(status_code=404, detail="Matchup not found")
    return detail


@router.get("/teams/{team_id}")
async def team_detail(team_id: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    """The team header: name, owner, logo, plus its record and standings
    rank this season (2026-10, the ESPN-style team sheet)."""
    async with pool.acquire() as conn:
        team = await queries.get_team(conn, team_id)
        if team is None or team["league_id"] != league_id:
            raise HTTPException(status_code=404, detail="Team not found")
        standings = await queries.get_standings(conn, team["season"], league_id)
    result = dict(team)
    for rank, row in enumerate(standings, start=1):
        if row["team_id"] == team_id:
            result.update(wins=row["wins"], losses=row["losses"], ties=row["ties"], rank=rank, team_count=len(standings))
            break
    return result


@router.get("/teams/{team_id}/roster")
async def team_roster(
    team_id: int, week: int, league_id: int = Depends(require_league_access), pool=Depends(get_pool)
):
    """Any team's roster for any week. Each row also carries a headshot,
    whether its NFL team is on bye that week, and that week's opponent
    and kickoff, so another team's roster reads like your own."""
    async with pool.acquire() as conn:
        team = await queries.get_team(conn, team_id)
        if team is None or team["league_id"] != league_id:
            raise HTTPException(status_code=404, detail="Team not found")
        rows = [dict(r) for r in await queries.get_roster_for_week(conn, team["season"], team_id, week)]
        bye_weeks = await queries.get_bye_weeks(conn, team["season"])
        espn_ids = {
            r["sleeper_player_id"]: r["espn_player_id"]
            for r in await conn.fetch(
                "SELECT sleeper_player_id, espn_player_id FROM players "
                "WHERE sleeper_player_id = ANY($1::text[]) AND espn_player_id IS NOT NULL",
                [r["player_id"] for r in rows if isinstance(r.get("player_id"), str)],
            )
        }
    try:
        schedule = schedule_lookup_by_pro_team(await get_week_scoreboard(week, team["season"]))
    except Exception:
        schedule = {}  # opponents are a nice-to-have; the roster still loads
    for row in rows:
        row["on_bye"] = bye_weeks.get(row["pro_team"]) == week
        row.setdefault("next_opponent", None)
        row.setdefault("game_time", None)
        row.update({k: v for k, v in schedule.get(row["pro_team"], {}).items() if k != "opponent_pro_team"})
        player_id = row.get("player_id")
        if isinstance(player_id, int):
            # Seasons synced from ESPN key rows by ESPN's own id (D/STs negative).
            row["headshot_url"] = headshot_url(str(player_id), player_id, None) if player_id > 0 else None
        elif player_id is not None:
            row["headshot_url"] = headshot_url(player_id, espn_ids.get(player_id), row["position"])
        else:
            row["headshot_url"] = None
    return {"team": dict(team), "week": week, "roster": rows}


@router.get("/rivalries")
async def rivalries(league_id: int = Depends(require_league_access), pool=Depends(get_pool)):
    async with pool.acquire() as conn:
        rows = await queries.list_rivalries(conn, league_id)
        rivalries = []
        for r in rows:
            # The real all-time record, not the rivalries row's stored
            # counts, which never update (2026-10-13: the page's records
            # were stuck where they were imported).
            h2h = await queries.get_head_to_head(conn, r["owner_a_id"], r["owner_b_id"], league_id)
            rivalries.append({**dict(r), "all_time_wins_a": h2h["wins_a"], "all_time_wins_b": h2h["wins_b"], "ties": h2h["ties"]})
    return {"rivalries": rivalries}
