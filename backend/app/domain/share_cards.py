"""
What a shared card shows (2026-11-10, the share overhaul): one compact,
public-safe payload per kind, built live from the league's real data
so a shared live matchup keeps moving. Read by GET /share/{token}
(app/routers/share.py), which the web's card images and public share
page render (frontend/src/app/s/). Only what the card shows goes out:
first names, team names, scores, records and the week's headlines.

Kinds: matchup {matchup_id}, recap {season, week}, standings {season},
power {season, week}, awards {season, week}; the second pass
(2026-11-11): champion {season}, season_awards {season}, chug
{chug_id}, bet {bet_id}, trade {trade_id}, wheel {season}, invite {}
and player {game_id, player_id} (Gamecast); whatif {season, scenario,
team_id, record, seed, place} (2026-11-23, a What-If world) and survivor
{pool_id} (an invite to a survivor pool); bracket {season} (2026-12-01,
the bracket as a CFP projection graphic); path {season, team_id, path?}
(2026-12-01, a team's playoff scenario guide, or one path of it). A
builder returns None
when there's nothing to show yet (an unreleased recap, a week still
being played), and the link answers 404 until there is.
"""
import json
import logging
import re

from app.domain import narrative_engine, playoff_paths, playoff_scenarios, playoffs, power_rankings, recap_release, shoulda, weekly_awards
from app.domain.matchup_context import build_matchup_detail
from app.providers.nfl_scoreboard import get_week_scoreboard, is_week_final
from app.queries import chug as chug_queries
from app.queries import league as league_queries

logger = logging.getLogger(__name__)

_BENCH = {"BE", "IR", "TAXI"}
_HEADSHOT = "https://sleepercdn.com/content/nfl/players/thumb/{}.jpg"


def first_name(owner_name: str | None, goes_by: str | None = None) -> str:
    if goes_by:
        return goes_by
    parts = (owner_name or "").split()
    return parts[0] if parts else ""


def stat_line(raw: dict | None, position: str | None) -> str | None:
    """"9 rec · 148 yds · 2 TD" from a player's week stats."""
    if not raw:
        return None
    n = lambda k: int(round(float(raw.get(k) or 0)))  # noqa: E731
    bits: list[str] = []
    if position == "QB" or n("pass_yd") >= 50:
        if n("pass_yd"):
            bits.append(f"{n('pass_yd')} pass yds")
        if n("pass_td"):
            bits.append(f"{n('pass_td')} TD")
        if n("pass_int"):
            bits.append(f"{n('pass_int')} INT")
    if n("rush_yd") or n("rush_td"):
        bits.append(f"{n('rush_att')} car · {n('rush_yd')} yds" if n("rush_att") else f"{n('rush_yd')} rush yds")
        if n("rush_td"):
            bits.append(f"{n('rush_td')} TD")
    if n("rec"):
        bits.append(f"{n('rec')} rec · {n('rec_yd')} yds")
        if n("rec_td"):
            bits.append(f"{n('rec_td')} TD")
    return " · ".join(bits[:4]) or None


def headline(text: str, limit: int = 170) -> str:
    """The recap's first sentence, for the card."""
    first = re.split(r"(?<=[.!?])\s+", text.strip(), maxsplit=1)[0]
    return first if len(first) <= limit else first[: limit - 1].rsplit(" ", 1)[0] + "…"


async def _goes_by(conn, league_id: int, season: int) -> dict[int, str]:
    rows = await conn.fetch(
        """
        SELECT t.id AS team_id, o.display_name, o.goes_by
        FROM teams_by_season t JOIN owners o ON o.owner_id = t.owner_id
        WHERE t.league_id = $1 AND t.season = $2
        """,
        league_id, season,
    )
    return {r["team_id"]: first_name(r["display_name"], r["goes_by"]) for r in rows}


def _record(wins: int, losses: int, ties: int = 0) -> str:
    return f"{wins}-{losses}" + (f"-{ties}" if ties else "")


async def _scenarios(conn, season: int, league_id: int) -> dict | None:
    """This week's playoff scenarios (app/domain/playoff_scenarios.py).
    Best-effort: a card never fails because of them."""
    try:
        return await playoff_scenarios.get_week_scenarios(conn, season, league_id)
    except Exception:
        logger.warning("Playoff scenarios failed for the share card", exc_info=True)
        return None


async def _week_state(season: int, week: int) -> str:
    try:
        games = await get_week_scoreboard(week, season)
    except Exception:
        return "unknown"
    if is_week_final(games):
        return "final"
    if any(g.get("state") == "in" for g in games):
        return "live"
    return "upcoming"


# ---------------------------------------------------------------- matchup
async def matchup_card(conn, league_id: int, ref: dict) -> dict | None:
    detail = await build_matchup_detail(conn, int(ref["matchup_id"]))
    if detail is None or detail["league_id"] != league_id:
        return None
    season, week = detail["season"], detail["week"]
    names = await _goes_by(conn, league_id, season)
    sides = {}
    for key in ("home", "away"):
        s = detail[key]
        starters = [p for p in s["roster"] if p["lineup_slot"] not in _BENCH]
        sides[key] = {
            "name": names.get(s["team_id"]) or first_name(s["owner_name"]),
            "team_name": s["team_name"],
            "record": s["record"],
            "score": round(s["score"] or 0, 1),
            "projected": round(s["projected_total"] or 0, 1) if s.get("projected_total") is not None else None,
            "win_probability": s.get("win_probability"),
            "left_to_play": sum(1 for p in starters if p.get("game_status") not in ("in_progress", "final")),
            "_starters": starters,
            "_bench_crime": s.get("bench_crime"),
        }
    state = await _week_state(season, week)
    if state == "final" and all(p.get("game_status") in (None, "final") for k in sides for p in sides[k]["_starters"]):
        status = "final"
    elif any(p.get("game_status") == "in_progress" for k in sides for p in sides[k]["_starters"]):
        status = "live"
    else:
        status = "final" if state == "final" else "upcoming"

    # The full head-to-head picture (2026-11-29): every row of both
    # lineups and benches, the best lineup marked once the game is final
    # (app/domain/shoulda.py), and each record as it stood that week.
    slots = await shoulda.slots_unless_best_ball(conn, season, league_id) if status == "final" else None
    summary = shoulda.summarize(detail["home"], detail["away"], slots) if slots else None
    for key in ("home", "away"):
        s = detail[key]
        best = summary[key]["slots"] if summary else {}
        sides[key]["record"] = await _record_through(conn, league_id, season, s["team_id"], week, status == "final") or s["record"]

        def row(p: dict, benched: bool) -> dict:
            in_best = best.get(p["player_id"]) not in (None, "BE", "IR", "TAXI")
            return {
                "slot": p["lineup_slot"],
                "name": p["player_name"],
                "position": p["position"],
                "pro_team": p.get("pro_team"),
                "points": round(p["points_scored"], 1) if p.get("points_scored") is not None else None,
                "projected": round(p["points_projected"], 1) if p.get("points_projected") is not None else None,
                "line": stat_line(p.get("raw_stats"), p["position"]),
                "status": p.get("game_status"),
                "shoulda": bool(summary) and benched and in_best,
                "sit": bool(summary) and not benched and not in_best,
            }

        sides[key]["lineup"] = [row(p, False) for p in sides[key]["_starters"]]
        sides[key]["bench"] = [row(p, True) for p in s["roster"] if p["lineup_slot"] == "BE"]
        if summary:
            sides[key]["best"] = summary[key]["best"]
            sides[key]["left_on_bench"] = summary[key]["left"]

    home, away = sides["home"], sides["away"]
    # A playoff game spanning weeks is led on the combined score, and
    # its first week has no loser to second-guess (2026-12-13).
    pg = detail.get("playoff_game") if (detail.get("playoff_game") or {}).get("legs", 1) > 1 else None
    total = {"home": pg["home_total"], "away": pg["away_total"]} if pg else {"home": home["score"], "away": away["score"]}
    if pg:
        summary = None  # the bench verdict is one week's, not the game's
        # The card's big numbers are the combined score (2026-12-15);
        # this week's alone rides along as week_score.
        for key in ("home", "away"):
            sides[key]["week_score"] = sides[key]["score"]
            sides[key]["score"] = round(total[key] or 0, 1)
            sides[key]["projected"] = round(pg[f"{key}_projected_total"], 1)
    leader = home if total["home"] >= total["away"] else away
    trailer = away if leader is home else home
    stars = sorted(leader["_starters"], key=lambda p: p.get("points_scored") or 0, reverse=True)[:2]
    crime = trailer["_bench_crime"]
    out = {
        "season": season,
        "week": week,
        "status": status,
        "is_playoff": detail.get("is_playoff", False),
        "rivalry": (detail.get("rivalry") or {}).get("name"),
        "home": {k: v for k, v in home.items() if not k.startswith("_")},
        "away": {k: v for k, v in away.items() if not k.startswith("_")},
        "leader": "home" if leader is home else "away",
        "margin": round(abs(total["home"] - total["away"]), 1),
        "playoff_game": pg,
        # "Semifinal · Week 1 of 2", and whether the game has weeks to go
        # (a finished week of it is halftime, not a final).
        "round": f"{pg['label']} · Week {pg['leg']} of {pg['legs']}" if pg else None,
        "halftime": bool(pg and pg["leg"] < pg["legs"]),
        "stars": [
            {
                "name": p["player_name"],
                "position": p["position"],
                "pro_team": p.get("pro_team"),
                "points": round(p.get("points_scored") or 0, 1),
                "line": stat_line(p.get("raw_stats"), p["position"]),
                "headshot": _HEADSHOT.format(p["player_id"]) if p.get("player_id") and str(p["player_id"]).isdigit() else None,
            }
            for p in stars
            if (p.get("points_scored") or 0) > 0
        ],
        "bench_crime": (
            {"name": trailer["name"], "bench_player": crime["bench_player"], "started_player": crime["started_player"],
             "points": round(float(crime["points_diff"]), 1)}
            if crime and status == "final" else None
        ),
        "shoulda": (
            {
                "verdict": summary["verdict"],
                "loser": summary["loser"],
                "margin": summary["margin"],
                "could_have_won_by": summary["could_have_won_by"],
                "swap": summary.get("swap"),
                "sitters": summary["sitters"],
            }
            if summary else None
        ),
        # What's at stake for these two in the playoff race (2026-12-01):
        # this matchup's week while it's being played, the next week once
        # it's final.
        "scenarios": await _matchup_scenarios(conn, season, league_id, detail),
    }
    return out


async def _matchup_scenarios(conn, season: int, league_id: int, detail: dict) -> dict | None:
    if detail.get("is_playoff"):
        return None
    found = await _scenarios(conn, season, league_id)
    if not found:
        return None
    lines = {key: found["teams"].get(detail[key]["team_id"], {}).get("lines") for key in ("home", "away")}
    if not lines["home"] and not lines["away"]:
        return None
    return {"week": found["week"], "home": lines["home"] or [], "away": lines["away"] or []}


async def _record_through(conn, league_id: int, season: int, team_id: int, week: int, include_week: bool) -> str | None:
    """A team's record as it stood after `week` (or before it, while
    that week is still being played)."""
    last = week if include_week else week - 1
    row = await conn.fetchrow(
        """
        SELECT COUNT(*) FILTER (WHERE mine > theirs) AS w, COUNT(*) FILTER (WHERE mine < theirs) AS l,
               COUNT(*) FILTER (WHERE mine = theirs) AS t
        FROM (
            SELECT home_score AS mine, away_score AS theirs FROM matchups
            WHERE league_id = $1 AND season = $2 AND week <= $4 AND home_team_id = $3
              AND home_score IS NOT NULL AND away_score IS NOT NULL AND NOT COALESCE(is_playoff, false)
            UNION ALL
            SELECT away_score, home_score FROM matchups
            WHERE league_id = $1 AND season = $2 AND week <= $4 AND away_team_id = $3
              AND home_score IS NOT NULL AND away_score IS NOT NULL AND NOT COALESCE(is_playoff, false)
        ) g
        """,
        league_id, season, team_id, last,
    )
    if row is None or row["w"] + row["l"] + row["t"] == 0:
        return None
    return _record(row["w"], row["l"], row["t"])


# ---------------------------------------------------------------- recap
async def recap_card(conn, league_id: int, ref: dict) -> dict | None:
    season, week = int(ref["season"]), int(ref["week"])
    narrative = await narrative_engine.get_cached_weekly_narrative(conn, season, week, league_id)
    if not narrative or narrative["kind"] != "recap" or not narrative.get("text"):
        return None
    if not await recap_release.is_recap_released(conn, season, week):
        return None
    names = await _goes_by(conn, league_id, season)
    matchups = [dict(m) for m in await league_queries.list_week_matchups(conn, season, week, league_id)]
    scores = [(m["home_team_id"], m["home_score"]) for m in matchups] + [(m["away_team_id"], m["away_score"]) for m in matchups]
    scores = [(t, float(s)) for t, s in scores if s is not None]
    top = max(scores, key=lambda x: x[1]) if scores else None
    _, meltdown = await weekly_awards.get_overachiever_and_meltdown(conn, season, week, league_id)
    crime = await weekly_awards.get_biggest_bench_crime(conn, season, week, league_id)
    owed = []
    team_by_owner = {
        r["owner_id"]: r["id"]
        for r in await conn.fetch("SELECT id, owner_id FROM teams_by_season WHERE league_id = $1 AND season = $2", league_id, season)
    }
    for owner_id, chug in (await chug_queries.get_chug_standing_by_owner(conn, season, league_id)).items():
        if float(chug["outstanding_owed"] or 0) + float(chug["fined_owed"] or 0) > 0 and owner_id in team_by_owner:
            owed.append(names.get(team_by_owner[owner_id], ""))
    return {
        "season": season,
        "week": week,
        "headline": headline(narrative["text"]),
        "teaser": narrative["text"].strip()[:420],
        "top_score": {"name": names.get(top[0], ""), "points": round(top[1], 1)} if top else None,
        "meltdown": {"name": names.get(meltdown["team_id"], ""), "under": round(-meltdown["diff"], 1)} if meltdown and meltdown["diff"] < 0 else None,
        "bench_crime": {"name": names.get(crime["team_id"], ""), "points": round(float(crime["points_diff"]), 1)} if crime else None,
        "chugs_owed": [n for n in owed if n][:4],
    }


# ---------------------------------------------------------------- standings
async def standings_card(conn, league_id: int, ref: dict) -> dict | None:
    season = int(ref["season"])
    rows = await league_queries.get_standings(conn, season, league_id)
    if not rows:
        return None
    names = await _goes_by(conn, league_id, season)
    week = await conn.fetchval("SELECT current_week FROM league_state WHERE season = $1", season)
    # The Playoff Picture (2026-12-01): each team's scenarios for the next
    # week, shown on the Full standings picture.
    found = await _scenarios(conn, season, league_id)
    scenarios = (found or {}).get("teams", {})
    return {
        "season": season,
        "week": week,
        "playoff_teams": await league_queries.get_playoff_team_count(conn, season, league_id),
        "scenario_week": found["week"] if found else None,
        "teams": [
            {
                "seed": i,
                "name": names.get(r["team_id"]) or first_name(r["owner_name"]),
                "team_name": r["team_name"],
                "record": _record(r["wins"], r["losses"], r["ties"]),
                "points_for": round(float(r["points_for"] or 0)),
                "status": scenarios.get(r["team_id"], {}).get("status"),
                "scenarios": scenarios.get(r["team_id"], {}).get("lines", []),
            }
            for i, r in enumerate(rows, 1)
        ],
    }


# ---------------------------------------------------------------- power rankings
async def power_card(conn, league_id: int, ref: dict) -> dict | None:
    season, week = int(ref["season"]), int(ref["week"])
    rows = await power_rankings.get_week_power_rankings(conn, season, week, league_id)
    if not rows:
        return None
    names = await _goes_by(conn, league_id, season)

    def why(r: dict) -> str | None:
        luck = r.get("luck_wins")
        if luck is not None and luck <= -0.75:
            return f"{r.get('record') or ''}, {abs(luck):.1f} wins unlucky".strip(", ")
        if luck is not None and luck >= 0.75:
            return f"{r.get('record') or ''}, {luck:.1f} wins lucky".strip(", ")
        return r.get("note") or r.get("record")

    return {
        "season": season,
        "week": week,
        "teams": [
            {
                "rank": r["power_rank"],
                "name": names.get(r["team_id"]) or first_name(r["owner_name"]),
                "team_name": r["team_name"],
                "record": r.get("record"),
                "movement": r.get("movement"),
                "why": why(r),
            }
            for r in sorted(rows, key=lambda r: r["power_rank"])
        ],
    }


# ---------------------------------------------------------------- week awards
async def awards_card(conn, league_id: int, ref: dict) -> dict | None:
    season, week = int(ref["season"]), int(ref["week"])
    if await _week_state(season, week) not in ("final", "unknown"):
        return None
    names = await _goes_by(conn, league_id, season)
    matchups = [dict(m) for m in await league_queries.list_week_matchups(conn, season, week, league_id)]
    scores = [(m["home_team_id"], m["home_score"]) for m in matchups] + [(m["away_team_id"], m["away_score"]) for m in matchups]
    scores = [(t, float(s)) for t, s in scores if s is not None and float(s) > 0]
    over, melt = await weekly_awards.get_overachiever_and_meltdown(conn, season, week, league_id)
    crime = await weekly_awards.get_biggest_bench_crime(conn, season, week, league_id)
    clutch, choke = await weekly_awards.get_clutch_choke_of_week(conn, season, week, league_id)

    by_team_name = {
        r["team_name"]: names.get(r["id"], "")
        for r in await conn.fetch("SELECT id, team_name FROM teams_by_season WHERE league_id = $1 AND season = $2", league_id, season)
    }

    def who(team_id) -> str:
        return names.get(team_id, "")

    awards = []
    if scores:
        best = max(scores, key=lambda x: x[1])
        awards.append({"tone": "glory", "title": "Boom week", "name": who(best[0]), "value": f"{best[1]:.1f}", "note": "Top score of the week"})
    if melt and melt["diff"] < 0:
        awards.append({"tone": "shame", "title": "Meltdown", "name": who(melt["team_id"]), "value": f"−{-melt['diff']:.1f}", "note": "Under projection"})
    if over and over["diff"] > 0:
        awards.append({"tone": "glory", "title": "Overachiever", "name": who(over["team_id"]), "value": f"+{over['diff']:.1f}", "note": "Over projection"})
    if crime:
        awards.append({"tone": "shame", "title": "Bench crime", "name": who(crime["team_id"]), "value": f"{float(crime['points_diff']):.1f}",
                       "note": f"Sat {crime['bench_player']} for {crime['started_player']}"})
    if clutch:
        awards.append({"tone": "glory", "title": "Clutch", "name": by_team_name.get(clutch["team_name"], ""), "value": f"by {abs(clutch['margin']):.1f}", "note": clutch["reason"].capitalize()})
    if choke:
        awards.append({"tone": "shame", "title": "Choke", "name": by_team_name.get(choke["team_name"], ""), "value": f"by {abs(choke['margin']):.1f}", "note": choke["reason"].capitalize()})
    if not awards:
        return None
    return {"season": season, "week": week, "awards": awards[:6]}


# ---------------------------------------------------------------- champion
async def champion_card(conn, league_id: int, ref: dict) -> dict | None:
    season = int(ref["season"])
    champ = await conn.fetchrow(
        """
        SELECT sc.team_name, o.owner_id, o.display_name, o.goes_by,
               (SELECT t.id FROM teams_by_season t WHERE t.league_id = sc.league_id AND t.season = sc.season AND t.owner_id = sc.owner_id LIMIT 1) AS team_id,
               (SELECT count(*) FROM season_champions s2 WHERE s2.league_id = sc.league_id AND s2.owner_id = sc.owner_id AND s2.season <= sc.season) AS titles
        FROM season_champions sc JOIN owners o ON o.owner_id = sc.owner_id
        WHERE sc.league_id = $1 AND sc.season = $2
        """,
        league_id, season,
    )
    if champ is None:
        return None
    names = await _goes_by(conn, league_id, season)
    standing = next((r for r in await league_queries.get_standings(conn, season, league_id) if r["team_id"] == champ["team_id"]), None)
    final = await conn.fetchrow(
        """
        SELECT home_team_id, away_team_id, home_score, away_score FROM matchups
        WHERE league_id = $1 AND season = $2 AND is_playoff AND $3 IN (home_team_id, away_team_id)
        ORDER BY week DESC LIMIT 1
        """,
        league_id, season, champ["team_id"],
    )
    final_line = None
    if final and final["home_score"] is not None:
        home = final["home_team_id"] == champ["team_id"]
        mine, theirs = (final["home_score"], final["away_score"]) if home else (final["away_score"], final["home_score"])
        other = final["away_team_id"] if home else final["home_team_id"]
        final_line = f"Beat {names.get(other, 'the field')} {float(mine):.1f} – {float(theirs):.1f} in the final"
    return {
        "season": season,
        "name": first_name(champ["display_name"], champ["goes_by"]),
        "team_name": champ["team_name"],
        "record": _record(standing["wins"], standing["losses"], standing["ties"]) if standing else None,
        "points_for": round(float(standing["points_for"])) if standing else None,
        "titles": champ["titles"],
        "final": final_line,
    }


# ---------------------------------------------------------------- season awards
_SHAME = {"Bust Week", "Choke Artist", "Cold Streak", "Luckiest Win", "Snakebit Award", "Underachiever", "League Loser"}


async def season_awards_card(conn, league_id: int, ref: dict) -> dict | None:
    season = int(ref["season"])
    rows = await conn.fetch(
        """
        SELECT sa.award_type, sa.detail, o.display_name, o.goes_by
        FROM season_awards sa JOIN owners o ON o.owner_id = sa.owner_id
        WHERE sa.season = $1 AND sa.league_id = $2 ORDER BY sa.award_type
        """,
        season, league_id,
    )
    if not rows:
        return None
    awards = [
        {"tone": "shame" if r["award_type"] in _SHAME else "glory", "title": r["award_type"],
         "name": first_name(r["display_name"], r["goes_by"]), "note": r["detail"]}
        for r in rows
    ]
    awards.sort(key=lambda a: (a["tone"] != "glory", a["title"] != "Boom Week"))
    return {"season": season, "awards": awards[:8]}


# ---------------------------------------------------------------- chug
async def chug_card(conn, league_id: int, ref: dict) -> dict | None:
    row = await conn.fetchrow(
        """
        SELECT cs.id, cs.season, cs.week, cs.chug_time_seconds, cs.final_score, cs.roast, cs.hype_detail,
               o.owner_id, o.display_name, o.goes_by,
               (SELECT count(*) FROM chug_cheers cc WHERE cc.chug_id = cs.id) AS cheers
        FROM chug_scores cs LEFT JOIN owners o ON o.owner_id = cs.owner_id
        WHERE cs.id = $1 AND cs.league_id = $2
        """,
        int(ref["chug_id"]), league_id,
    )
    if row is None or row["final_score"] is None:
        return None
    hype = row["hype_detail"]
    hype = json.loads(hype) if isinstance(hype, str) else (hype or {})
    owed = await conn.fetchval(
        "SELECT outstanding_owed FROM chug_standing WHERE owner_id = $1 AND season = $2 AND league_id = $3",
        row["owner_id"], row["season"], league_id,
    )
    return {
        "season": row["season"],
        "week": row["week"],
        "name": first_name(row["display_name"], row["goes_by"]) or "Someone",
        "score": round(float(row["final_score"]), 1),
        "seconds": round(float(row["chug_time_seconds"]), 1) if row["chug_time_seconds"] is not None else None,
        "line": row["roast"] or hype.get("verdict"),
        "quote": hype.get("quote"),
        "bars": [
            {"label": label, "value": hype.get(key), "max": top}
            for key, label, top in (("commitment", "Commitment", 3), ("comedy", "Comedy", 3), ("self_roast", "Self-roast", 4))
            if hype.get(key) is not None
        ],
        "cheers": row["cheers"],
        "still_owed": float(owed) if owed is not None else None,
    }


# ---------------------------------------------------------------- bet
async def bet_card(conn, league_id: int, ref: dict) -> dict | None:
    bet = await conn.fetchrow(
        """
        SELECT b.id, b.stake_cents, b.payout_cents, b.odds_american, b.status, b.placed_at, b.created_at,
               u.display_name AS user_name, o.display_name, o.goes_by
        FROM bets b JOIN users u ON u.id = b.user_id LEFT JOIN owners o ON o.owner_id = b.owner_id
        WHERE b.id = $1 AND b.league_id = $2
        """,
        int(ref["bet_id"]), league_id,
    )
    if bet is None:
        return None
    legs = await conn.fetch(
        "SELECT description, player_name, sleeper_player_id, status, final_value FROM bet_legs WHERE bet_id = $1 ORDER BY position",
        bet["id"],
    )
    return {
        "name": first_name(bet["display_name"] or bet["user_name"], bet["goes_by"]),
        "stake": bet["stake_cents"] / 100 if bet["stake_cents"] is not None else None,
        "payout": bet["payout_cents"] / 100 if bet["payout_cents"] is not None else None,
        "odds": bet["odds_american"],
        "status": bet["status"],
        "legs": [
            {"text": l["description"], "status": l["status"],
             "headshot": _HEADSHOT.format(l["sleeper_player_id"]) if l["sleeper_player_id"] and str(l["sleeper_player_id"]).isdigit() else None}
            for l in legs
        ],
    }


# ---------------------------------------------------------------- trade
async def trade_card(conn, league_id: int, ref: dict) -> dict | None:
    trade = await conn.fetchrow(
        "SELECT id, season, proposing_team_id, receiving_team_id, status, accepted_at, resolved_at FROM trades WHERE id = $1 AND league_id = $2",
        int(ref["trade_id"]), league_id,
    )
    if trade is None or trade["status"] != "accepted":
        return None
    names = await _goes_by(conn, league_id, trade["season"])
    assets = await conn.fetch(
        """
        SELECT ta.to_team_id, ta.sleeper_player_id, p.full_name, p.position, p.pro_team
        FROM trade_assets ta LEFT JOIN players p ON p.sleeper_player_id = ta.sleeper_player_id
        WHERE ta.trade_id = $1 AND ta.sleeper_player_id IS NOT NULL ORDER BY ta.id
        """,
        trade["id"],
    )
    picks = await conn.fetch(
        "SELECT to_team_id, count(*) AS n FROM trade_assets WHERE trade_id = $1 AND future_pick_id IS NOT NULL GROUP BY to_team_id",
        trade["id"],
    )
    pick_count = {r["to_team_id"]: r["n"] for r in picks}

    def side(team_id: int) -> dict:
        return {
            "name": names.get(team_id, ""),
            "players": [
                {"name": a["full_name"] or "A player", "position": a["position"], "pro_team": a["pro_team"],
                 "headshot": _HEADSHOT.format(a["sleeper_player_id"]) if str(a["sleeper_player_id"]).isdigit() else None}
                for a in assets if a["to_team_id"] == team_id
            ][:3],
            "picks": pick_count.get(team_id, 0),
        }

    when = trade["accepted_at"] or trade["resolved_at"]
    return {
        "season": trade["season"],
        "date": when.strftime("%b %-d") if when else None,
        "sides": [side(trade["proposing_team_id"]), side(trade["receiving_team_id"])],
    }


# ---------------------------------------------------------------- punishment wheel
async def wheel_card(conn, league_id: int, ref: dict) -> dict | None:
    season = int(ref["season"])
    spun = await conn.fetchrow(
        "SELECT text, items_snapshot FROM season_punishments WHERE league_id = $1 AND season = $2", league_id, season
    )
    if spun is None:
        return None
    rows = await league_queries.get_standings(conn, season, league_id)
    names = await _goes_by(conn, league_id, season)
    last = rows[-1] if rows else None
    items = spun["items_snapshot"]
    items = json.loads(items) if isinstance(items, str) else (items or [])
    return {
        "season": season,
        "text": spun["text"],
        "loser": {"name": names.get(last["team_id"]) or first_name(last["owner_name"]), "record": _record(last["wins"], last["losses"], last["ties"])} if last else None,
        "slices": len(items),
    }


# ---------------------------------------------------------------- what-if
_SCENARIO = re.compile(r"^[a-z]{1,2}\.[0-9a-z.,:~-]{0,600}$")
_PROJECTED_RECORD = re.compile(r"^\d{1,2}-\d{1,2}(-\d{1,2})?( proj\.)?$")


async def whatif_card(conn, league_id: int, ref: dict) -> dict | None:
    """A What-If world someone built: the scenario rides along so the app
    and web open it exactly as made. The simulated record, seed and finish
    come from the sharer's phone (the simulation runs there), so they're
    checked for shape and the team must be in this league."""
    season = int(ref["season"])
    scenario, record = str(ref["scenario"]), str(ref["record"])
    if not _SCENARIO.match(scenario) or not _PROJECTED_RECORD.match(record):
        return None
    team = await conn.fetchrow(
        "SELECT team_name FROM teams_by_season WHERE league_id = $1 AND season = $2 AND id = $3",
        league_id, season, int(ref["team_id"]),
    )
    if team is None:
        return None
    names = await _goes_by(conn, league_id, season)
    place = ref.get("place")
    return {
        "season": season,
        "scenario": scenario,
        "name": names.get(int(ref["team_id"])) or team["team_name"],
        "team_name": team["team_name"],
        "record": record,
        "seed": int(ref["seed"]),
        "place": int(place) if place else None,
    }


# ---------------------------------------------------------------- bracket
async def bracket_card(conn, league_id: int, ref: dict) -> dict | None:
    """The bracket for the share picture (frontend lib/bracketBoard.ts
    lays it out): before the playoffs, seeded as the standings stand
    today; once they're on, the real bracket. A box only fills with a
    real result. Teams go out by list position, not their ids."""
    season = int(ref["season"])
    world = await playoffs.get_playoff_world(conn, season, league_id)
    if world is None:
        return None
    rows = await league_queries.get_standings(conn, season, league_id)
    names = await _goes_by(conn, league_id, season)
    order = [r["team_id"] for r in rows]
    key = {team_id: i for i, team_id in enumerate(order)}
    seed_of = {team_id: i + 1 for i, team_id in enumerate(order)}
    live = world["status"] == "live"

    games, done = [], {}
    for g in world["games"]:
        def side(i: int):
            src = g["sources"][i]
            if live and g["team_a_id"] is not None and g["team_b_id"] is not None:
                return (g["team_a_id"], g["team_a_seed"]) if i == 0 else (g["team_b_id"], g["team_b_seed"])
            if src["kind"] == "seed":
                team = order[src["seed"] - 1] if src["seed"] <= len(order) else None
                return team, src["seed"] if team is not None else None
            prior = done.get(src["code"])
            team = prior and prior[src["kind"]]
            return team, (seed_of.get(team) if not live else prior["seeds"].get(team)) if team else None

        (a, seed_a), (b, seed_b) = side(0), side(1)
        winner = g["winner_team_id"] if live and g["winner_team_id"] in (a, b) and a is not None else None
        loser = (b if winner == a else a) if winner is not None else None
        done[g["code"]] = {"winner": winner, "loser": loser, "seeds": {a: seed_a, b: seed_b}}
        games.append({
            "code": g["code"], "bracket": g["bracket"], "round": g["round"], "label": g["label"],
            "sources": g["sources"], "places": g.get("places"), "weeks": g["weeks"], "toilet_bowl": g["toilet_bowl"],
            "a": key.get(a), "b": key.get(b), "seedA": seed_a, "seedB": seed_b,
            "winner": key.get(winner), "loser": key.get(loser), "settled": winner is not None,
        })

    logos = {t["team_id"]: t["logo_url"] for t in world["teams"]}
    played = [g["week"] for g in world["schedule"] if g["played"]]
    return {
        "season": season,
        "status": world["status"],
        "week": max(played) if played else None,
        "regular_season_last_week": world["regular_season_last_week"],
        "teams": [
            {
                "name": names.get(r["team_id"]) or first_name(r["owner_name"]),
                "team_name": r["team_name"],
                "record": _record(r["wins"], r["losses"], r["ties"]),
                "logo": logos.get(r["team_id"]),
            }
            for r in rows
        ],
        "games": games,
    }


# ---------------------------------------------------------------- path
async def path_card(conn, league_id: int, ref: dict) -> dict | None:
    """A team's scenario guide (frontend lib/pathGuide.ts words it): its
    week's paths in, if it wins and if it loses, or just the one `path`
    (1-based, of the win side). Teams go out by list position, not ids."""
    season, team_id = int(ref["season"]), int(ref["team_id"])
    paths = await playoff_paths.get_team_paths(conn, season, league_id, team_id)
    if paths is None:
        return None
    goal = ref.get("goal") or "playoffs"
    if goal != "playoffs":
        # A bye or the 1 seed (2026-12-07): that race's paths instead.
        paths = next((g for g in paths["goals"] if g["goal"] == goal), None)
        if paths is None:
            return None
    world = await playoffs.get_playoff_world(conn, season, league_id)
    names = await _goes_by(conn, league_id, season)
    team_names = {t["team_id"]: t["team_name"] for t in world["teams"]}
    order = [t["team_id"] for t in world["teams"]]
    key = {t: i for i, t in enumerate(order)}

    def side(s: dict | None) -> dict | None:
        if s is None:
            return None
        return {
            "verdict": s["verdict"],
            "more_ways": s["more_ways"],
            "seed": s.get("seed"),
            "paths": [
                {**p, "results": [{"winner": key[r["winner"]], "loser": key[r["loser"]]} for r in p["results"]]}
                for p in s["paths"]
            ],
        }

    pick = ref.get("path")
    win = side(paths.get("win") or paths.get("any"))
    if pick is not None and (win is None or not 1 <= int(pick) <= len(win["paths"])):
        return None
    return {
        "season": season,
        "week": paths["week"],
        "names": [names.get(t) or team_names[t] for t in order],
        "team": key[team_id],
        "team_name": team_names[team_id],
        "opponent": key.get(paths["opponent_id"]),
        "record": paths["record"],
        "path": int(pick) if pick is not None else None,
        "goal": goal,
        "win": win,
        "loss": side(paths.get("loss")),
        "games": [{"code": g["code"], "bracket": g["bracket"], "round": g["round"], "sources": g["sources"], "places": g.get("places"), "weeks": g["weeks"]} for g in world["games"]],
    }


# ---------------------------------------------------------------- survivor
async def survivor_card(conn, league_id: int, ref: dict) -> dict | None:
    """A survivor pool to join: this league's, or a stand-alone one (anyone
    with its code joins those, so a member of any league may share it)."""
    pool = await conn.fetchrow(
        """
        SELECT p.id, p.season, p.name, p.join_code, p.start_week, p.lives, p.league_id,
               (SELECT count(*) FROM survivor_entries e WHERE e.pool_id = p.id) AS entries,
               (SELECT count(*) FROM survivor_entries e WHERE e.pool_id = p.id AND e.eliminated_week IS NULL) AS alive
        FROM survivor_pools p
        WHERE p.id = $1 AND (p.league_id = $2 OR p.league_id IS NULL)
        """,
        int(ref["pool_id"]), league_id,
    )
    if pool is None:
        return None
    return {
        "pool_id": pool["id"],
        "season": pool["season"],
        "name": pool["name"],
        "join_code": pool["join_code"],
        "start_week": pool["start_week"],
        "lives": pool["lives"],
        "entries": pool["entries"],
        "alive": pool["alive"],
        "league_only": pool["league_id"] is not None,
    }


# ---------------------------------------------------------------- invite
async def invite_card(conn, league_id: int, ref: dict) -> dict | None:
    league = await conn.fetchrow(
        """
        SELECT l.name, l.invite_code, l.team_count, l.chug_enabled, l.league_type, l.roster_preset,
               u.display_name AS commish
        FROM leagues l LEFT JOIN users u ON u.id = l.created_by_user_id
        WHERE l.id = $1
        """,
        league_id,
    )
    if league is None or not league["invite_code"]:
        return None
    members = await conn.fetchval("SELECT count(*) FROM league_members WHERE league_id = $1", league_id)
    seats = max((league["team_count"] or 0) - members, 0) if league["team_count"] else None
    return {
        "invite_code": league["invite_code"],
        "commissioner": first_name(league["commish"]),
        "members": members,
        "team_count": league["team_count"],
        "seats_left": seats,
        "chug_rule": bool(league["chug_enabled"]),
        "league_type": league["league_type"],
    }


# ---------------------------------------------------------------- Gamecast player
async def player_card(conn, league_id: int, ref: dict) -> dict | None:
    from app.gamecast import service as gamecast_service
    from app.gamecast.boxscore import get_box_score

    game_id, player_id = str(ref["game_id"]), str(ref["player_id"])
    try:
        box = await get_box_score(conn, game_id)
    except Exception:
        return None
    lines = [
        {"title": category["title"], "labels": category["labels"], "stats": athlete["stats"], "team": team["abbr"], "name": athlete["name"], "position": athlete["position"]}
        for team in box.get("teams", [])
        for category in team["categories"]
        for athlete in category["athletes"]
        if str(athlete.get("player_id")) == player_id
    ]
    if not lines:
        return None
    game = gamecast_service.get_cached_state(game_id)
    if game is None:
        try:
            game, _ = await gamecast_service.refresh_game(conn, game_id)
        except Exception:
            game = None
    points = None
    if game is not None:
        pts = await conn.fetchval(
            "SELECT fantasy_points FROM player_week_stats WHERE sleeper_player_id = $1 AND season = $2 AND week = $3 AND league_id = $4",
            player_id, game.season, game.week, league_id,
        )
        points = round(float(pts), 1) if pts is not None else None
    keep = {"Passing": ["C/ATT", "YDS", "TD", "INT"], "Rushing": ["CAR", "YDS", "TD", "LONG"], "Receiving": ["TGTS", "REC", "YDS", "TD"]}
    tiles = []
    for line in lines:
        wanted = [i for i, l in enumerate(line["labels"]) if l in keep.get(line["title"], [])] or list(range(min(4, len(line["labels"]))))
        tiles.append({"title": line["title"], "stats": [{"label": line["labels"][i], "value": line["stats"][i] if i < len(line["stats"]) else "–"} for i in wanted]})
    status = game.status.value if game else ("final" if box.get("final") else "in_progress")
    return {
        "name": lines[0]["name"],
        "position": lines[0]["position"],
        "team": lines[0]["team"],
        "points": points,
        "headshot": _HEADSHOT.format(player_id) if player_id.isdigit() else None,
        "game": {
            "away": game.away_team.abbr if game else None, "home": game.home_team.abbr if game else None,
            "away_score": game.away_team.score if game else None, "home_score": game.home_team.score if game else None,
            "status": status, "clock": f"Q{game.period} {game.clock}" if game and game.period and game.clock and status == "in_progress" else None,
        },
        "lines": tiles[:3],
    }


BUILDERS = {
    "matchup": matchup_card,
    "recap": recap_card,
    "standings": standings_card,
    "power": power_card,
    "awards": awards_card,
    "champion": champion_card,
    "season_awards": season_awards_card,
    "chug": chug_card,
    "bet": bet_card,
    "trade": trade_card,
    "wheel": wheel_card,
    "invite": invite_card,
    "player": player_card,
    "whatif": whatif_card,
    "survivor": survivor_card,
    "bracket": bracket_card,
    "path": path_card,
}
