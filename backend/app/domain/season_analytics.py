"""
Season analytics (2026-12-07): how every team in a league was built and
managed, from its weekly lineups. Live all season (finished weeks only)
and league-wide: every manager sees every team.

What it answers, per team:
- positions: which position carried the team — starters' points by
  position, the share of the team's points, and how far above or below
  the league's average team that position finished.
- flex: what went in each flex slot (RB/WR/TE, superflex, IDP flex),
  how often, and what it scored.
- lineup: points scored against the best lineup the roster allowed
  (best_ball.optimal_lineup over real points), points left on the
  bench, perfect weeks, and losses the bench would have won.
- players: the team's top scorers as starters, and the benched
  player who cost the most — only weeks the best lineup would have
  started him count (a backup QB piling up bench points doesn't).
- luck: the all-play record (every week against every other team)
  against the real one.
- weekly: average, spread, best and worst week.
Each number also gets its league rank.

Regular season only: everyone plays every week, so teams compare
fairly (past playoff rounds here also ran two NFL weeks per matchup).
The current season counts weeks before the live lineup week — a week
still being played isn't in yet.

Which lineup table is the truth, per league and season (audited
2026-12-07 against every matchup score):
- an ESPN or Sleeper connected league reads `rosters`, the source's
  own box scores (130/130 team-weeks match the scoreboard; the app's
  roster_history only started mid-season there and is scored with this
  app's rules, not the source's);
- a league drafted in this app reads roster_history scored from
  player_week_stats (every team-week matches);
- an older season with neither reads `rosters`.
`data_check` reports how many team-weeks matched the scoreboard, so a
gap shows instead of a silently wrong number.
"""
import json
from collections import Counter, defaultdict
from statistics import mean, pstdev

from app.domain.best_ball import optimal_lineup
from app.domain.league_format import get_league_format, lineups_are_automatic
from app.domain.roster_source import uses_in_app_rosters
from app.domain.roster_slots import (
    BENCH_SLOT_LABEL,
    IR_SLOT_LABEL,
    MULTI_POSITION_SLOTS,
    STARTER_SLOTS,
    TAXI_SLOT_LABEL,
    fantasy_position,
)
from app.queries.league import get_lineup_week

_OUT = {BENCH_SLOT_LABEL, IR_SLOT_LABEL, TAXI_SLOT_LABEL}
# The order positions are listed in.
POSITION_ORDER = ("QB", "RB", "WR", "TE", "K", "DEF", "DL", "LB", "DB")
_PERFECT = 0.05


def _position(raw: str | None) -> str | None:
    """`rosters` says D/ST where players says DEF."""
    if raw == "D/ST":
        return "DEF"
    return fantasy_position(raw)


def _r(x: float, places: int = 1) -> float:
    return round(x, places) + 0.0  # never -0.0


def infer_roster_slots(rows: list[dict]) -> dict[str, int]:
    """A season with no draft_config (one played before this app ran
    the league): the most of each starter slot any team filled in any
    week."""
    counts: dict[str, int] = {}
    per_week: dict[tuple, Counter] = defaultdict(Counter)
    for r in rows:
        if r["lineup_slot"] not in _OUT:
            per_week[(r["team_id"], r["week"])][r["lineup_slot"]] += 1
    for c in per_week.values():
        for slot, n in c.items():
            counts[slot] = max(counts.get(slot, 0), n)
    return counts


def _rank(values: dict[int, float], higher_is_better: bool = True) -> dict[int, int]:
    """Competition ranking (1, 2, 2, 4)."""
    ordered = sorted(values.values(), reverse=higher_is_better)
    return {tid: ordered.index(v) + 1 for tid, v in values.items()}


def compute(
    rows: list[dict],
    scores: list[dict],
    teams: list[dict],
    roster_slots: dict[str, int],
    lineups_automatic: bool = False,
) -> dict:
    """rows: one per player per team-week — team_id, week, player_key,
    player_name, position, lineup_slot, points (None = didn't play).
    scores: one per team-week of the finished regular season — team_id,
    week, score, opp_score (None when there's no head-to-head
    opponent). teams: team_id, team_name, owner_id."""
    weeks = sorted({s["week"] for s in scores})
    score_by = {(s["team_id"], s["week"]): s for s in scores}
    lineup_by: dict[tuple, list[dict]] = defaultdict(list)
    for r in rows:
        if (r["team_id"], r["week"]) in score_by:
            lineup_by[(r["team_id"], r["week"])].append({**r, "position": _position(r["position"])})

    flex_slots = [s for s in STARTER_SLOTS if s in MULTI_POSITION_SLOTS and roster_slots.get(s)]
    team_ids = [t["team_id"] for t in teams]
    out: dict[int, dict] = {}
    matched = covered = 0

    for tid in team_ids:
        pos_pts: dict[str, float] = defaultdict(float)
        flex = {s: {"by_position": defaultdict(lambda: {"starts": 0, "points": 0.0}), "points": 0.0, "starts": 0} for s in flex_slots}
        started: dict[str, dict] = {}
        benched: dict[str, dict] = {}
        actual_total = best_total = 0.0
        perfect = 0
        bench_losses = []
        worst_left = None
        lineup_weeks = 0
        for w in weeks:
            s = score_by.get((tid, w))
            lineup = lineup_by.get((tid, w))
            if not s or not lineup:
                continue
            lineup_weeks += 1
            starters_sum = 0.0
            for p in lineup:
                pts = float(p["points"] or 0)
                if p["lineup_slot"] in _OUT:
                    continue
                starters_sum += pts
                if p["position"]:
                    pos_pts[p["position"]] += pts
                st = started.setdefault(p["player_key"], {"name": p["player_name"], "position": p["position"], "points": 0.0, "starts": 0})
                st["points"] += pts
                st["starts"] += 1
                if p["lineup_slot"] in flex:
                    f = flex[p["lineup_slot"]]
                    f["points"] += pts
                    f["starts"] += 1
                    f["by_position"][p["position"]]["starts"] += 1
                    f["by_position"][p["position"]]["points"] += pts
            covered += 1
            if abs(starters_sum - float(s["score"])) < _PERFECT:
                matched += 1

            played = [
                {"sleeper_player_id": p["player_key"], "position": p["position"], "lineup_slot": p["lineup_slot"], "value": float(p["points"])}
                for p in lineup if p["points"] is not None
            ]
            slots = optimal_lineup(played, roster_slots)
            best = sum(p["value"] for p in played if slots[p["sleeper_player_id"]] not in _OUT)
            for p in lineup:
                if p["lineup_slot"] == BENCH_SLOT_LABEL and p["points"] and slots.get(p["player_key"]) not in (None, *_OUT):
                    b = benched.setdefault(p["player_key"], {"name": p["player_name"], "position": p["position"], "points": 0.0, "weeks": 0})
                    b["points"] += float(p["points"])
                    b["weeks"] += 1
            best = max(best, starters_sum)  # a slot left empty by the config guess never makes "best" worse than real
            left = best - starters_sum
            actual_total += starters_sum
            best_total += best
            if left < _PERFECT:
                perfect += 1
            if worst_left is None or left > worst_left["left"]:
                worst_left = {"week": w, "left": _r(left)}
            opp = s.get("opp_score")
            if opp is not None and float(s["score"]) < float(opp) and best > float(opp):
                bench_losses.append({"week": w, "score": _r(float(s["score"])), "best": _r(best), "opp_score": _r(float(opp))})

        team_scores = [float(score_by[(tid, w)]["score"]) for w in weeks if (tid, w) in score_by]
        # All-play: each week against every other team's score.
        ap_w = ap_l = ap_t = 0
        wins = losses = ties = 0
        for w in weeks:
            s = score_by.get((tid, w))
            if not s:
                continue
            mine = float(s["score"])
            for other in team_ids:
                o = score_by.get((other, w))
                if other == tid or not o:
                    continue
                ap_w += mine > float(o["score"])
                ap_l += mine < float(o["score"])
                ap_t += mine == float(o["score"])
            if s.get("opp_score") is not None:
                opp = float(s["opp_score"])
                wins += mine > opp
                losses += mine < opp
                ties += mine == opp
        ap_games = ap_w + ap_l + ap_t
        ap_pct = (ap_w + ap_t / 2) / ap_games if ap_games else None
        h2h_games = wins + losses + ties

        out[tid] = {
            "team_id": tid,
            "_pos": dict(pos_pts),
            "_actual": actual_total,
            "_best": best_total,
            "_lineup_weeks": lineup_weeks,
            "lineup": None if lineups_automatic or not lineup_weeks else {
                "points": _r(actual_total),
                "best_possible": _r(best_total),
                "efficiency": _r(100 * actual_total / best_total) if best_total else None,
                "left_on_bench": _r(best_total - actual_total),
                "perfect_weeks": perfect,
                "weeks": lineup_weeks,
                "worst_week": worst_left if worst_left and worst_left["left"] >= _PERFECT else None,
                "bench_losses": bench_losses,
            },
            "flex": [
                {
                    "slot": slot,
                    "starts": f["starts"],
                    "points": _r(f["points"]),
                    "per_start": _r(f["points"] / f["starts"]) if f["starts"] else None,
                    "by_position": sorted(
                        ({"position": pos, "starts": v["starts"], "points": _r(v["points"])} for pos, v in f["by_position"].items()),
                        key=lambda x: (-x["starts"], -x["points"]),
                    ),
                }
                for slot, f in flex.items()
            ],
            "players": {
                "top_starters": [
                    {**v, "points": _r(v["points"]), "share": _r(100 * v["points"] / actual_total) if actual_total else None}
                    for v in sorted(started.values(), key=lambda v: -v["points"])[:5]
                ],
                "should_have_started": next(
                    ({**v, "points": _r(v["points"])} for v in sorted(benched.values(), key=lambda v: -v["points"])),
                    None,
                ),
            },
            "luck": {
                "record": {"wins": wins, "losses": losses, "ties": ties} if h2h_games else None,
                "all_play": {"wins": ap_w, "losses": ap_l, "ties": ap_t, "pct": _r(100 * ap_pct)} if ap_pct is not None else None,
                # Wins above what the all-play rate says the schedule should have given.
                "wins_above_expected": _r(wins + ties / 2 - ap_pct * h2h_games) if ap_pct is not None and h2h_games else None,
            },
            "weekly": {
                "average": _r(mean(team_scores)),
                "spread": _r(pstdev(team_scores)) if len(team_scores) > 1 else 0.0,
                "best": _r(max(team_scores)),
                "worst": _r(min(team_scores)),
                "games": len(team_scores),
            } if team_scores else None,
        }

    # Positions, against the league's average team.
    with_lineups = [t for t in out.values() if t["_lineup_weeks"]]
    positions = [p for p in POSITION_ORDER if any(t["_pos"].get(p) for t in with_lineups)]
    league_avg = {p: mean(t["_pos"].get(p, 0.0) for t in with_lineups) for p in positions} if with_lineups else {}
    pos_rank = {p: _rank({t["team_id"]: t["_pos"].get(p, 0.0) for t in with_lineups}) for p in positions}
    for t in out.values():
        if not t["_lineup_weeks"]:
            t["positions"], t["carried_by"] = [], None
            continue
        rows_ = []
        for p in positions:
            pts = t["_pos"].get(p, 0.0)
            rows_.append({
                "position": p,
                "points": _r(pts),
                "share": _r(100 * pts / t["_actual"]) if t["_actual"] else None,
                "league_avg": _r(league_avg[p]),
                "vs_league": _r(pts - league_avg[p]),
                "rank": pos_rank[p][t["team_id"]],
            })
        t["positions"] = rows_
        top = max(rows_, key=lambda r: r["vs_league"])
        t["carried_by"] = top["position"] if top["vs_league"] > 0 else None

    # League ranks on the headline numbers.
    def ranked(key, values, higher=True):
        ranks = _rank(values, higher)
        for tid, rk in ranks.items():
            out[tid].setdefault("ranks", {})[key] = rk

    ranked("points_for", {tid: sum(float(score_by[(tid, w)]["score"]) for w in weeks if (tid, w) in score_by) for tid in team_ids})
    if not lineups_automatic:
        lined = [t for t in with_lineups if t["_best"]]
        ranked("efficiency", {t["team_id"]: t["_actual"] / t["_best"] for t in lined})
        ranked("left_on_bench", {t["team_id"]: t["_best"] - t["_actual"] for t in lined}, higher=False)
    ranked("all_play", {tid: t["luck"]["all_play"]["pct"] for tid, t in out.items() if t["luck"]["all_play"]})
    ranked("luck", {tid: t["luck"]["wins_above_expected"] for tid, t in out.items() if t["luck"]["wins_above_expected"] is not None})
    for slot in flex_slots:
        ranked(f"flex:{slot}", {tid: next(f["points"] for f in t["flex"] if f["slot"] == slot) for tid, t in out.items() if t["_lineup_weeks"]})

    names = {t["team_id"]: t for t in teams}
    result = []
    for tid in team_ids:
        t = out[tid]
        for k in ("_pos", "_actual", "_best", "_lineup_weeks"):
            t.pop(k)
        t.setdefault("ranks", {})
        t["team_name"] = names[tid]["team_name"]
        t["owner_id"] = names[tid]["owner_id"]
        result.append(t)
    result.sort(key=lambda t: t["ranks"].get("points_for", 99))
    return {
        "weeks": weeks,
        "positions": positions,
        "league_avg": {p: _r(v) for p, v in league_avg.items()},
        "flex_slots": flex_slots,
        "teams": result,
        "data_check": {"team_weeks": len(scores), "with_lineup": covered, "matches_scoreboard": matched},
    }


# ---------------------------------------------------------------- loading

async def lineup_source(conn, season: int, league_id: int) -> str:
    """'rosters' or 'history' — see the module docstring."""
    mirrored = await conn.fetchval(
        "SELECT EXISTS(SELECT 1 FROM league_espn_connections WHERE league_id = $1)"
        " OR EXISTS(SELECT 1 FROM league_sleeper_connections WHERE league_id = $1)",
        league_id,
    )
    if mirrored:
        return "rosters"
    return "history" if await uses_in_app_rosters(conn, season, league_id) else "rosters"


async def _final_weeks_scores(conn, season: int, league_id: int) -> list[dict]:
    lineup_week = await get_lineup_week(conn, season)
    rows = await conn.fetch(
        """
        SELECT m.week, m.home_team_id, m.away_team_id, m.home_score, m.away_score
        FROM matchups m
        JOIN teams_by_season t ON t.id = m.home_team_id
        WHERE m.season = $1 AND t.league_id = $2 AND NOT COALESCE(m.is_playoff, FALSE)
          AND m.home_score IS NOT NULL AND m.away_score IS NOT NULL
          AND ($3::int IS NULL OR m.week < $3)
        """,
        season, league_id, lineup_week,
    )
    scores = []
    for m in rows:
        bye = m["home_team_id"] == m["away_team_id"]
        scores.append({"team_id": m["home_team_id"], "week": m["week"], "score": m["home_score"], "opp_score": None if bye else m["away_score"]})
        if not bye:
            scores.append({"team_id": m["away_team_id"], "week": m["week"], "score": m["away_score"], "opp_score": m["home_score"]})
    return scores


async def _lineup_rows(conn, season: int, league_id: int, source: str, weeks: list[int]) -> list[dict]:
    if not weeks:
        return []
    if source == "history":
        rows = await conn.fetch(
            """
            SELECT rh.team_id, rh.week, rh.sleeper_player_id AS player_key, p.full_name AS player_name,
                   p.position, rh.lineup_slot, pws.fantasy_points AS points
            FROM roster_history rh
            JOIN teams_by_season t ON t.id = rh.team_id
            JOIN players p ON p.sleeper_player_id = rh.sleeper_player_id
            LEFT JOIN player_week_stats pws
                ON pws.season = rh.season AND pws.week = rh.week
               AND pws.sleeper_player_id = rh.sleeper_player_id AND pws.league_id = t.league_id
            WHERE rh.season = $1 AND t.league_id = $2 AND rh.week = ANY($3::int[])
            """,
            season, league_id, weeks,
        )
    else:
        rows = await conn.fetch(
            """
            SELECT r.team_id, r.week,
                   COALESCE(p.sleeper_player_id, 'espn:' || r.espn_player_id::text, 'name:' || r.player_name) AS player_key,
                   r.player_name, r.position, r.lineup_slot, r.points_scored AS points
            FROM rosters r
            JOIN teams_by_season t ON t.id = r.team_id
            LEFT JOIN LATERAL (
                SELECT sleeper_player_id FROM players WHERE espn_player_id = r.espn_player_id
                ORDER BY sleeper_player_id LIMIT 1
            ) p ON TRUE
            WHERE r.season = $1 AND t.league_id = $2 AND r.week = ANY($3::int[])
            """,
            season, league_id, weeks,
        )
    return [dict(r) for r in rows]


async def build_season_analytics(conn, season: int, league_id: int) -> dict:
    scores = await _final_weeks_scores(conn, season, league_id)
    weeks = sorted({s["week"] for s in scores})
    source = await lineup_source(conn, season, league_id)
    rows = await _lineup_rows(conn, season, league_id, source, weeks)
    teams = [dict(t) for t in await conn.fetch(
        "SELECT id AS team_id, team_name, owner_id FROM teams_by_season WHERE season = $1 AND league_id = $2",
        season, league_id,
    )]
    raw = await conn.fetchval("SELECT roster_slots FROM draft_config WHERE season = $1 AND league_id = $2", season, league_id)
    if raw is not None:
        roster_slots = json.loads(raw) if isinstance(raw, str) else raw
    else:
        roster_slots = infer_roster_slots(rows)
    automatic = lineups_are_automatic(await get_league_format(conn, league_id))
    result = compute(rows, scores, teams, roster_slots, lineups_automatic=automatic)
    result.update({"season": season, "league_id": league_id, "source": source})
    return result
