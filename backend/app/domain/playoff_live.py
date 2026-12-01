"""
Live win chances for playoff games (2026-12-01, the Living Bracket): each
game being played this week, as team A's chance to advance.

A playoff game can span weeks (weeks_per_matchup), so this week's matchup
win probability (app/domain/win_probability.py, through the week's matchup
context) isn't the game's: points from earlier weeks count, and weeks
still to come are unknown. Same normal model as win_probability.py, over
the whole game: each team's final = points already in the game + this
week's live projected total (matchup_context's projected_total) + each
remaining week at its season scoring average; the spread is the league's
weekly score deviation, scaled by how much of the game is still to play
(this week's unplayed share, from projected vs scored, plus each week to
come). A game still undecided never shows 0 or 100.
"""
import math

from app.domain.matchup_context import build_week_matchup_context
from app.domain.playoffs import get_playoff_world
from app.queries import league as league_queries

_CAP = 99.9


def _phi(z: float) -> float:
    return 0.5 * (1 + math.erf(z / math.sqrt(2)))


async def get_live_chances(conn, season: int, league_id: int) -> dict:
    """{"week": n, "games": {code: chance team A advances, 0-100}}."""
    week = await conn.fetchval("SELECT current_week FROM league_state WHERE season = $1", season)
    world = await get_playoff_world(conn, season, league_id)
    if week is None or world is None or world["status"] != "live":
        return {"week": week, "games": {}}
    live = [g for g in world["games"] if week in g["weeks"] and g["team_a_id"] and g["team_b_id"] and not g["winner_team_id"]]
    if not live:
        return {"week": week, "games": {}}

    context = await build_week_matchup_context(conn, season, week, league_id)
    by_pair = {}
    for m in context["matchups"]:
        h, a = m["home"], m["away"]
        by_pair[frozenset((h["team_id"], a["team_id"]))] = {h["team_id"]: h, a["team_id"]: a}
    stdev = await league_queries.get_team_score_stdev(conn, season, league_id) or 25.0
    ppg = _ppg(world)

    games = {}
    for g in live:
        sides = by_pair.get(frozenset((g["team_a_id"], g["team_b_id"])))
        if not sides:
            continue
        rows = await conn.fetch(
            """
            SELECT m.week, m.home_team_id, m.home_score, m.away_score FROM matchups m
            JOIN playoff_bracket_matchups b ON b.id = m.playoff_bracket_matchup_id
            WHERE b.season = $1 AND b.league_id = $2 AND b.code = $3 AND m.week < $4
            """,
            season, league_id, g["code"], week,
        )
        prior = {g["team_a_id"]: 0.0, g["team_b_id"]: 0.0}
        for r in rows:
            away = g["team_b_id"] if r["home_team_id"] == g["team_a_id"] else g["team_a_id"]
            prior[r["home_team_id"]] += float(r["home_score"] or 0)
            prior[away] += float(r["away_score"] or 0)
        weeks_after = len([w for w in g["weeks"] if w > week])

        def final(team: int) -> tuple[float, float]:
            s = sides[team]
            scored = float(s.get("score") or 0)
            projected = float(s.get("projected_total") or scored)
            left = max(0.0, min(1.0, (projected - scored) / projected)) if projected > 0 else 1.0
            return prior[team] + projected + weeks_after * ppg.get(team, projected), left + weeks_after

        mean_a, share_a = final(g["team_a_id"])
        mean_b, share_b = final(g["team_b_id"])
        spread = stdev * math.sqrt(max(share_a + share_b, 1e-6))
        chance = 100 * _phi((mean_a - mean_b) / spread)
        games[g["code"]] = round(min(_CAP, max(100 - _CAP, chance)), 1)
    return {"week": week, "games": games}


def _ppg(world: dict) -> dict[int, float]:
    total: dict[int, float] = {}
    count: dict[int, int] = {}
    for g in world["schedule"]:
        if not g["played"]:
            continue
        for team, score in ((g["home_team_id"], g["home_score"]), (g["away_team_id"], g["away_score"])):
            total[team] = total.get(team, 0.0) + score
            count[team] = count.get(team, 0) + 1
    return {t: total[t] / count[t] for t in total}
