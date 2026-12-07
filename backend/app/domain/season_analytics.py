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

from app.domain import season_extras as extras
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


def group_lineups(rows: list[dict], scores: list[dict]) -> dict[tuple, list[dict]]:
    """{(team_id, week): lineup rows} for the finished weeks, positions normalized."""
    score_by = {(s["team_id"], s["week"]) for s in scores}
    lineup_by: dict[tuple, list[dict]] = defaultdict(list)
    for r in rows:
        if (r["team_id"], r["week"]) in score_by:
            lineup_by[(r["team_id"], r["week"])].append({**r, "position": _position(r["position"])})
    return lineup_by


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
    lineup_by = group_lineups(rows, scores)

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
        t["owner_name"] = names[tid].get("owner_name")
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
        scores.append({"team_id": m["home_team_id"], "week": m["week"], "score": m["home_score"],
                       "opp_score": None if bye else m["away_score"], "opp_team_id": None if bye else m["away_team_id"]})
        if not bye:
            scores.append({"team_id": m["away_team_id"], "week": m["week"], "score": m["away_score"],
                           "opp_score": m["home_score"], "opp_team_id": m["home_team_id"]})
    return scores


async def _lineup_rows(conn, season: int, league_id: int, source: str, weeks: list[int]) -> list[dict]:
    if not weeks:
        return []
    if source == "history":
        rows = await conn.fetch(
            """
            SELECT rh.team_id, rh.week, rh.sleeper_player_id AS player_key, p.full_name AS player_name,
                   p.position, rh.lineup_slot, pws.fantasy_points AS points, rh.points_projected AS projected,
                   p.pro_team, pws.raw_stats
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
                   r.player_name, r.position, r.lineup_slot, r.points_scored AS points,
                   r.points_projected AS projected, r.pro_team, st.raw_stats
            FROM rosters r
            JOIN teams_by_season t ON t.id = r.team_id
            LEFT JOIN LATERAL (
                SELECT sleeper_player_id FROM players WHERE espn_player_id = r.espn_player_id
                ORDER BY sleeper_player_id LIMIT 1
            ) p ON TRUE
            LEFT JOIN LATERAL (
                -- NFL stat lines are the same in every league; any league's copy will do.
                SELECT raw_stats FROM player_week_stats
                WHERE season = r.season AND week = r.week AND sleeper_player_id = p.sleeper_player_id LIMIT 1
            ) st ON TRUE
            WHERE r.season = $1 AND t.league_id = $2 AND r.week = ANY($3::int[])
            """,
            season, league_id, weeks,
        )
    return [dict(r) for r in rows]


async def _building_data(conn, season: int, league_id: int) -> tuple[list[dict], list[dict]]:
    """(draft, moves) — imported history when the league has it for the
    season, else this app's own draft_picks / roster_transactions /
    trades. Same shape either way (see season_extras.team_building)."""
    draft = [dict(r) for r in await conn.fetch(
        """
        SELECT team_id, player_key, player_name AS name, position, round, pick_number, is_keeper
        FROM history_draft_picks WHERE league_id = $1 AND season = $2
        """,
        league_id, season,
    )]
    moves = [dict(r) for r in await conn.fetch(
        """
        SELECT team_id, week, kind, player_key, player_name AS name, position, bid, partner_team_id,
               provider || ':' || source_id AS trade_key
        FROM history_moves WHERE league_id = $1 AND season = $2
        """,
        league_id, season,
    )]
    if not draft:
        draft = [dict(r) for r in await conn.fetch(
            """
            SELECT t.id AS team_id, dp.sleeper_player_id AS player_key, p.full_name AS name, p.position,
                   dp.round, dp.pick_number, dp.is_keeper
            FROM draft_picks dp
            JOIN teams_by_season t ON t.owner_id = dp.owner_id AND t.season = dp.season AND t.league_id = dp.league_id
            JOIN players p ON p.sleeper_player_id = dp.sleeper_player_id
            WHERE dp.league_id = $1 AND dp.season = $2
            """,
            league_id, season,
        )]
    if not moves:
        rows = await conn.fetch(
            """
            SELECT rt.team_id, rt.added_sleeper_player_id AS added, rt.dropped_sleeper_player_id AS dropped,
                   a.full_name AS added_name, a.position AS added_pos, d.full_name AS dropped_name, d.position AS dropped_pos
            FROM roster_transactions rt
            LEFT JOIN players a ON a.sleeper_player_id = rt.added_sleeper_player_id
            LEFT JOIN players d ON d.sleeper_player_id = rt.dropped_sleeper_player_id
            WHERE rt.league_id = $1 AND rt.season = $2
            """,
            league_id, season,
        )
        for r in rows:
            if r["added"]:
                moves.append({"team_id": r["team_id"], "week": None, "kind": "add", "player_key": r["added"], "name": r["added_name"],
                              "position": r["added_pos"], "bid": None, "partner_team_id": None, "trade_key": None})
            if r["dropped"]:
                moves.append({"team_id": r["team_id"], "week": None, "kind": "drop", "player_key": r["dropped"], "name": r["dropped_name"],
                              "position": r["dropped_pos"], "bid": None, "partner_team_id": None, "trade_key": None})
        for r in await conn.fetch(
            """
            SELECT ta.trade_id, ta.from_team_id, ta.to_team_id, ta.sleeper_player_id, p.full_name, p.position
            FROM trades tr JOIN trade_assets ta ON ta.trade_id = tr.id
            JOIN players p ON p.sleeper_player_id = ta.sleeper_player_id
            WHERE tr.league_id = $1 AND tr.season = $2 AND tr.status = 'accepted' AND ta.sleeper_player_id IS NOT NULL
            """,
            league_id, season,
        ):
            base = {"week": None, "player_key": r["sleeper_player_id"], "name": r["full_name"], "position": r["position"],
                    "bid": None, "trade_key": f"app:{r['trade_id']}"}
            moves.append({**base, "team_id": r["to_team_id"], "kind": "trade_in", "partner_team_id": r["from_team_id"]})
            moves.append({**base, "team_id": r["from_team_id"], "kind": "trade_out", "partner_team_id": r["to_team_id"]})
    for d in draft:
        d["position"] = _position(d["position"])
    for m in moves:
        m["position"] = _position(m["position"])
    return draft, moves


async def build_season_analytics(conn, season: int, league_id: int) -> dict:
    scores = await _final_weeks_scores(conn, season, league_id)
    weeks = sorted({s["week"] for s in scores})
    source = await lineup_source(conn, season, league_id)
    rows = await _lineup_rows(conn, season, league_id, source, weeks)
    teams = [dict(t) for t in await conn.fetch(
        """
        SELECT t.id AS team_id, t.team_name, t.owner_id, o.display_name AS owner_name
        FROM teams_by_season t JOIN owners o ON o.owner_id = t.owner_id
        WHERE t.season = $1 AND t.league_id = $2
        """,
        season, league_id,
    )]
    raw = await conn.fetchval("SELECT roster_slots FROM draft_config WHERE season = $1 AND league_id = $2", season, league_id)
    if raw is not None:
        roster_slots = json.loads(raw) if isinstance(raw, str) else raw
    else:
        roster_slots = infer_roster_slots(rows)
    automatic = lineups_are_automatic(await get_league_format(conn, league_id))
    result = compute(rows, scores, teams, roster_slots, lineups_automatic=automatic)

    # Part two: season_extras.
    lineup_by = group_lineups(rows, scores)
    team_ids = [t["team_id"] for t in teams]
    draft, moves = await _building_data(conn, season, league_id)
    rules = {r["stat_category"]: float(r["points_per_unit"]) for r in await conn.fetch(
        "SELECT stat_category, points_per_unit FROM league_scoring_rules WHERE league_id = $1 AND season = $2", league_id, season
    )}
    sched = extras.schedule_swap(scores, team_ids)
    gut = {} if automatic else extras.gut_calls(lineup_by, roster_slots)
    dead = extras.dead_starts(lineup_by)
    close = extras.close_games(scores)
    nfl = extras.nfl_exposure(lineup_by)
    tds = extras.touchdown_share(lineup_by, rules)
    built = extras.team_building(lineup_by, draft, moves, team_ids)
    for t in result["teams"]:
        tid = t["team_id"]
        t["schedule"] = sched.get(tid)
        t["gut"] = gut.get(tid)
        t["dead_starts"] = dead.get(tid, {"count": 0, "points_lost": 0.0, "players": []}) if t["lineup"] else None
        t["close_games"] = close.get(tid, {"wins": 0, "losses": 0})
        t["nfl_teams"] = nfl.get(tid)
        t["touchdowns"] = tds.get(tid)
        t["dna"] = built["dna"].get(tid)
        t["draft"] = built["draft"].get(tid)
        t["waivers"] = built["waivers"].get(tid) if moves else None
        t["trades"] = built["trades"].get(tid)
    result["trades"] = built["ledger"]
    result["highlights"] = extras.highlights(result)
    total_weeks = await conn.fetchval(
        """
        SELECT count(DISTINCT m.week) FROM matchups m JOIN teams_by_season t ON t.id = m.home_team_id
        WHERE m.season = $1 AND t.league_id = $2 AND NOT COALESCE(m.is_playoff, FALSE)
        """,
        season, league_id,
    )
    result.update({
        "season": season, "league_id": league_id, "source": source,
        "season_complete": bool(result["weeks"]) and len(result["weeks"]) >= (total_weeks or 0),
    })
    return result


async def build_career(conn, league_id: int) -> dict:
    """Every season this league has scores for, per manager (owner):
    seasons, career record and all-play, titles, lineup IQ, luck, what
    usually carried them, and head-to-head against everyone."""
    seasons = [r["season"] for r in await conn.fetch(
        """
        SELECT DISTINCT m.season FROM matchups m JOIN teams_by_season t ON t.id = m.home_team_id
        WHERE t.league_id = $1 AND m.home_score IS NOT NULL ORDER BY 1
        """,
        league_id,
    )]
    results = [await build_season_analytics(conn, s, league_id) for s in seasons]
    results = [r for r in results if r["weeks"]]
    games = [dict(r) for r in await conn.fetch(
        """
        SELECT m.season, m.week, ha.owner_id AS a_owner, aw.owner_id AS b_owner, m.home_score AS a_score,
               m.away_score AS b_score, COALESCE(m.is_playoff, FALSE) AS is_playoff
        FROM matchups m
        JOIN teams_by_season ha ON ha.id = m.home_team_id
        JOIN teams_by_season aw ON aw.id = m.away_team_id
        WHERE ha.league_id = $1 AND m.home_score IS NOT NULL AND m.away_score IS NOT NULL
        """,
        league_id,
    )]
    champions = {r["season"]: r["owner_id"] for r in await conn.fetch(
        "SELECT season, owner_id FROM season_champions WHERE league_id = $1", league_id
    )}
    finishes = {(r["season"], r["owner_id"]): r["final_rank"] for r in await conn.fetch(
        """
        SELECT fs.season, t.owner_id, fs.final_rank FROM final_standings fs
        JOIN teams_by_season t ON t.id = fs.team_id WHERE fs.league_id = $1
        """,
        league_id,
    )}
    owners = {r["owner_id"]: r["display_name"] for r in await conn.fetch(
        "SELECT DISTINCT o.owner_id, o.display_name FROM owners o JOIN teams_by_season t ON t.owner_id = o.owner_id WHERE t.league_id = $1",
        league_id,
    )}
    managers = extras.career(results, games, champions, finishes)
    for m in managers:
        m["name"] = owners.get(m["owner_id"])
        for v in m["head_to_head"]:
            v["name"] = owners.get(v["owner_id"])
    return {"league_id": league_id, "seasons": [r["season"] for r in results], "managers": managers}
