"""
A team's paths into the playoffs this week (2026-12-01, Your Path and the
scenario guide cards): every way in, as numbered results that all have to
happen, each ending in a verdict — "Aaron beats Bailey, Grant beats Clay,
Niko beats Ryan, Jeff beats Ian: LORENZO IN". Locks only, never odds.

Every way the week's other games can go is checked (2^n, n other games,
at most MAX_OTHER_GAMES). In the regular season's last week the order is
wins, then points for, so a team level with others on wins at the cut is
decided by season points for — a fact the week settles, so a path may end
"…and the most points for of every team that ends 7-6". Earlier weeks
have games after this one, so a path there is only a result set that
clinches against every way the rest of the season can go (app/domain/
clinch.py's proofs) and points for never enters it.

Paths are the shortest result sets that guarantee the outcome (up to
MAX_TERM_GAMES results each, MAX_PATHS paths); more_ways says some
outcomes that get the team in aren't covered by the listed paths.

Past a playoff spot, the same paths run for a first-round bye and the
1 seed (goal_paths: the top `byes`, the top 1), for any race still open.

Root for is built from the paths, never from odds: the results the paths
need, tagged with which paths. Where paths disagree on a game (Path 1
needs Grant, Path 3 needs Clay), the side the clean locks need wins and
the other side is named as what it opens instead.
"""
from itertools import combinations, product

from app.domain.clinch import _eliminated, _worst_place, bye_count
from app.domain.league_format import get_league_format, ranks_by_points
from app.domain.playoffs import get_playoff_world

MAX_OTHER_GAMES = 10
MAX_TERM_GAMES = 4
MAX_PATHS = 6

IN, OUT, OPEN = "in", "out", "open"
GOAL_PLAYOFFS, GOAL_BYE, GOAL_TOP_SEED = "playoffs", "bye", "top_seed"


async def get_team_paths(conn, season: int, league_id: int, team_id: int) -> dict | None:
    world = await get_playoff_world(conn, season, league_id)
    if world is None or not world.get("schedule_complete", True) or team_id not in {t["team_id"] for t in world["teams"]}:
        return None
    if ranks_by_points(await get_league_format(conn, league_id)):
        return None
    team_ids = [t["team_id"] for t in world["teams"]]
    spots = world["playoff_team_count"]
    result = team_paths(team_ids, world["schedule"], spots, team_id)
    if result is not None:
        byes = bye_count(spots)
        result["byes"] = byes
        result["goal"] = GOAL_PLAYOFFS
        result["goals"] = goal_paths(team_ids, world["schedule"], spots, byes, team_id)
    return result


def goal_paths(team_ids: list[int], schedule: list[dict], spots: int, byes: int, team: int) -> list[dict]:
    """The same paths for the races past a playoff spot (2026-12-07): a
    first-round bye (top `byes`) and the 1 seed. Only a race this week
    can lock: not one already won, nor one no result this week settles
    (out of reach, or still open whatever happens). With a
    single bye, the bye is the 1 seed, so it's only the 1 seed."""
    goals = []
    for goal, cutoff in ((GOAL_BYE, byes), (GOAL_TOP_SEED, 1)):
        if cutoff < 1 or cutoff >= spots or (goal == GOAL_BYE and cutoff == 1):
            continue
        found = team_paths(team_ids, schedule, cutoff, team)
        if found is None:
            continue
        verdicts = {found[k]["verdict"] for k in ("win", "loss", "any") if k in found}
        # Already won, or nothing this week locks it: no race to show.
        if verdicts == {"in"} or not verdicts & {"in", "paths"}:
            continue
        goals.append({"goal": goal, **found})
    return goals


def team_paths(team_ids: list[int], schedule: list[dict], spots: int, team: int) -> dict | None:
    wins = {t: 0 for t in team_ids}
    losses = {t: 0 for t in team_ids}
    pf = {t: 0.0 for t in team_ids}
    remaining = []
    for g in schedule:
        home, away = g["home_team_id"], g["away_team_id"]
        if home not in wins or away not in wins:
            continue
        if not g["played"]:
            remaining.append(g)
            continue
        if g["home_score"] == g["away_score"]:
            return None
        pf[home] += g["home_score"]
        pf[away] += g["away_score"]
        winner, loser = (home, away) if g["home_score"] > g["away_score"] else (away, home)
        wins[winner] += 1
        losses[loser] += 1
    if not remaining:
        return None
    last_played = max((g["week"] for g in schedule if g["played"]), default=0)
    if any(g["week"] < last_played for g in remaining):
        return None  # unsynced scores (see playoff_scenarios)

    week = min(g["week"] for g in remaining)
    this_week = [(g["home_team_id"], g["away_team_id"]) for g in remaining if g["week"] == week]
    future = [(g["home_team_id"], g["away_team_id"]) for g in remaining if g["week"] != week]
    mine = next((g for g in this_week if team in g), None)
    others = [g for g in this_week if g is not mine]
    if len(others) > MAX_OTHER_GAMES:
        return None
    opponent = (mine[1] if mine[0] == team else mine[0]) if mine else None
    last_week = not future

    def status(my_win: bool | None, combo: tuple) -> tuple:
        w = dict(wins)
        if mine is not None:
            w[team if my_win else opponent] += 1
        for (home, away), home_won in zip(others, combo):
            w[home if home_won else away] += 1
        if last_week:
            above = sum(1 for o in team_ids if o != team and w[o] > w[team])
            level = tuple(o for o in team_ids if o != team and w[o] == w[team])
            room = spots - above
            if room <= 0:
                return (OUT, 0, level, above)
            if room >= len(level) + 1:
                return (IN, room, level, above)
            return (OPEN, room, level, above)
        place = _worst_place(team, w, future, spots)
        if place is not None and place <= spots:
            return (IN, spots, (), None)
        if _eliminated(team, w, future, spots):
            return (OUT, 0, (), None)
        return (OPEN, 0, (), None)

    outcomes = list(product((0, 1), repeat=len(others)))
    results = [(True, "win"), (False, "loss")] if mine else [(None, "any")]
    sides, tables = {}, {}
    for my_win, key in results:
        table = tables[key] = {c: status(my_win, c) for c in outcomes}
        record = _record(wins[team] + (1 if my_win else 0), losses[team] + (1 if my_win is False else 0))
        sides[key] = _side(table, others, record, spots, last_week)

    best_key = "win" if "win" in sides else "any"
    best = sides[best_key]
    return {
        "week": week,
        "last_week": last_week,
        "team_id": team,
        "opponent_id": opponent,
        "record": _record(wins[team], losses[team]),
        "points_for": round(pf[team], 1),
        **sides,
        "root_for": _root_for(best, others),
        "race": _race(tables[best_key], team, pf, others) if any(p["kind"] == "points" for p in best["paths"]) else [],
    }


def _record(w: int, l: int) -> str:
    return f"{w}-{l}"


def _side(table: dict, games: list, record: str, spots: int, last_week: bool) -> dict:
    statuses = {s[0] for s in table.values()}
    if statuses == {OUT}:
        return {"verdict": "out", "paths": [], "more_ways": False}
    if statuses == {IN}:
        return {"verdict": "in", "paths": [], "more_ways": False, "seed": _seeds(table.values(), None)}

    paths = []
    clean = {c for c, s in table.items() if s[0] == IN}
    for term in _terms(games, clean):
        matching = [s for c, s in table.items() if _matches(c, term)]
        paths.append({"kind": "lock", "results": _results(games, term), "top": None, "record": record, "seed": _seeds(matching, None)})
    covered = set().union(*([{c for c in table if _matches(c, t)} for t in _terms(games, clean)] or [set()]))

    if last_week:
        found = []
        top = max((s[1] for s in table.values() if s[0] == OPEN), default=0)
        for k in range(1, top + 1):
            good = {c for c, s in table.items() if s[0] == IN or (s[0] == OPEN and s[1] >= k)}
            for term in _terms(games, good):
                if not all(table[c][0] == IN for c in table if _matches(c, term)):
                    found.append((term, k))
        # A path an easier one already says goes: fewer results and at
        # least as many spots on points.
        found = [
            (t, k) for t, k in found
            if not any((t2, k2) != (t, k) and set(t2.items()) <= set(t.items()) and k2 >= k for t2, k2 in found)
        ]
        # And one whose every outcome another path already covers at
        # least as easily (Path 1 or Path 3 below, for the same results).
        locks = _terms(games, clean)
        for term, k in list(reversed(found)):
            rest = [(t2, k2) for t2, k2 in found if (t2, k2) != (term, k)]
            if all(
                any(_matches(c, t2) for t2 in locks) or any(_matches(c, t2) and k2 >= k for t2, k2 in rest)
                for c in table if _matches(c, term) and table[c][0] != OUT
            ):
                found.remove((term, k))
        for term, k in found:
            matching = [s for c, s in table.items() if _matches(c, term) and s[0] != OUT]
            paths.append({"kind": "points", "results": _results(games, term), "top": k, "record": record, "seed": _seeds(matching, k)})
            covered |= {c for c in table if _matches(c, term)}

    reachable = {c for c, s in table.items() if s[0] != OUT}
    paths = sorted(paths, key=lambda p: (p["kind"] != "lock", len(p["results"]) if p["kind"] == "lock" else p["top"], len(p["results"])))
    return {
        "verdict": "paths" if paths else "open",
        "paths": paths[:MAX_PATHS],
        "more_ways": len(paths) > MAX_PATHS or not reachable <= covered,
    }


def _terms(games: list, good: set) -> list[dict]:
    """The shortest result sets (game index -> 1 home wins / 0 away wins)
    whose every outcome is in `good`. {} when every outcome is."""
    if not good:
        return []
    if len(good) == 2 ** len(games):
        return [{}]
    found: list[dict] = []
    for size in range(1, min(MAX_TERM_GAMES, len(games)) + 1):
        for idx in combinations(range(len(games)), size):
            for picks in product((0, 1), repeat=size):
                term = dict(zip(idx, picks))
                if any(set(f.items()) <= set(term.items()) for f in found):
                    continue
                if all(c in good for c in _outcomes_matching(len(games), term)):
                    found.append(term)
    return found


def _outcomes_matching(n: int, term: dict):
    free = [i for i in range(n) if i not in term]
    for picks in product((0, 1), repeat=len(free)):
        combo = [0] * n
        for i, v in term.items():
            combo[i] = v
        for i, v in zip(free, picks):
            combo[i] = v
        yield tuple(combo)


def _matches(combo: tuple, term: dict) -> bool:
    return all(combo[i] == v for i, v in term.items())


def _results(games: list, term: dict) -> list[dict]:
    out = []
    for i, home_won in sorted(term.items()):
        home, away = games[i]
        winner, loser = (home, away) if home_won else (away, home)
        out.append({"winner": winner, "loser": loser})
    return out


def _seeds(statuses, k: int | None) -> list[int] | None:
    """The seeds a team can finish with across these outcomes, if it gets
    in: below every team above it, and within its level group's spots."""
    lo, hi = None, None
    for s in statuses:
        if s[0] == OUT or s[3] is None:
            continue
        first = s[3] + 1
        last = s[3] + (len(s[2]) + 1 if s[0] == IN else (k or s[1]))
        lo = first if lo is None else min(lo, first)
        hi = last if hi is None else max(hi, last)
    return [lo, hi] if lo is not None else None


def _root_for(side: dict | None, games: list) -> list[dict]:
    if not side or not side.get("paths"):
        return []
    tally: dict[tuple, dict] = {}
    for n, path in enumerate(side["paths"], 1):
        for r in path["results"]:
            entry = tally.setdefault((r["winner"], r["loser"]), {"winner": r["winner"], "loser": r["loser"], "paths": [], "lock": False})
            entry["paths"].append(n)
            entry["lock"] = entry["lock"] or path["kind"] == "lock"

    def rank(e: dict) -> tuple:
        # Clean locks first, then the most paths, then the earliest path.
        return (not e["lock"], -len(e["paths"]), min(e["paths"]))

    def order(e: dict) -> tuple:
        # The game the paths disagree on decides between them: it leads.
        return ("instead" not in e, *rank(e))

    picked = []
    for key, entry in tally.items():
        other = tally.get((key[1], key[0]))
        if other is not None:
            if rank(other) < rank(entry):
                continue
            entry = {**entry, "instead": {"winner": other["winner"], "paths": other["paths"]}}
        picked.append(entry)
    picked.sort(key=order)
    return [{k: v for k, v in e.items() if k != "lock"} for e in picked]


def _race(table: dict | None, team: int, pf: dict, games: list) -> list[dict]:
    """For points paths: every team that can end level with this one at
    the cut, its season points for and the gap, and how it gets there:
    `joins` "win" or "loss" (only with that result this week) or "either"."""
    if not table:
        return []
    level_when: dict[int, set] = {}
    for combo, s in table.items():
        if s[0] != OPEN:
            continue
        for o in s[2]:
            won = next((bool(combo[i]) == (g[0] == o) for i, g in enumerate(games) if o in g), None)
            level_when.setdefault(o, set()).add(won)
    if not level_when:
        return []
    mine = round(pf[team], 1)
    rows = [{"team_id": team, "points_for": mine, "gap": 0.0, "joins": "either"}]
    for o in sorted(level_when, key=lambda t: -pf[t]):
        theirs = round(pf[o], 1)
        joins = "win" if level_when[o] == {True} else "loss" if level_when[o] == {False} else "either"
        rows.append({"team_id": o, "points_for": theirs, "gap": round(mine - theirs, 1), "joins": joins})
    return rows
