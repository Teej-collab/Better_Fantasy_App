"""
This week's playoff scenarios (2026-12-01): for every team, in plain
English, what this week's results would lock in — "Clinches a playoff
spot with a win, or with a loss if Bowmen beats Jeff", "Eliminated with a
loss". Shown under the matchup share card (its two teams) and on the
league-wide Playoff Picture card.

Same rule as the clinch marks (app/domain/clinch.py), whose proofs this
reuses: a scenario only says what's certain. For each way this week's
games can go, the team's clinch or elimination is proven against every
way the weeks after it can go, with teams level on wins counted against
it (points for could break that tie either way). So "clinches with a
win" is always true, though a team can sometimes get in on points in
ways a line doesn't mention.

Each line is the shortest set of other results that guarantees it (up to
MAX_TERM_GAMES games a condition, MAX_TERMS conditions); anything longer
reads as "with a win and some help". Head-to-head only, and only while
the regular season has a week left and nobody's tied a game — the same
cases where clinch marks are decided mid-season.
"""
from itertools import combinations, product

from app.domain.clinch import (
    BYE,
    ELIMINATED,
    PLAYOFFS,
    TOP_SEED,
    _eliminated,
    _worst_place,
    bye_count,
    clinch_marks,
)
from app.domain.league_format import get_league_format, ranks_by_points
from app.domain.playoffs import get_playoff_world

MAX_TERM_GAMES = 3
MAX_TERMS = 3
# 2^this outcomes of the other games are checked per team.
MAX_OTHER_GAMES = 10

NOTHING_YET = "Nothing locks in either way this week"

_GOAL_LABEL = {PLAYOFFS: "a playoff spot", BYE: "a first-round bye", TOP_SEED: "the 1 seed"}


async def get_week_scenarios(conn, season: int, league_id: int) -> dict | None:
    world = await get_playoff_world(conn, season, league_id)
    if world is None:
        return None
    names = {t["team_id"]: t["name"] for t in world["teams"]}
    by_points = ranks_by_points(await get_league_format(conn, league_id))
    spots = world["playoff_team_count"]
    return week_scenarios(names, world["schedule"], spots, bye_count(spots), by_points)


def week_scenarios(names: dict[int, str], schedule: list[dict], spots: int, byes: int, by_points: bool) -> dict | None:
    """{"week": n, "teams": {team_id: {"status", "lines"}}} for the next
    unplayed regular-season week, or None when nothing can be said.
    status: "clinched" (has everything it can get), "eliminated", or
    "alive"."""
    team_ids = list(names)
    wins = {t: 0.0 for t in team_ids}
    remaining: list[dict] = []
    for g in schedule:
        home, away = g["home_team_id"], g["away_team_id"]
        if home not in wins or away not in wins:
            continue
        if not g["played"]:
            remaining.append(g)
            continue
        if g["home_score"] == g["away_score"]:
            return None
        wins[home if g["home_score"] > g["away_score"] else away] += 1
    if not remaining or by_points:
        return None
    # An unplayed game in a week before one that's been played means the
    # league's scores are missing (unsynced 0-0 rows), not a game still
    # to come: nothing sound can be said.
    last_played = max((g["week"] for g in schedule if g["played"]), default=0)
    if any(g["week"] < last_played for g in remaining):
        return None

    week = min(g["week"] for g in remaining)
    this_week = [(g["home_team_id"], g["away_team_id"]) for g in remaining if g["week"] == week]
    future = [(g["home_team_id"], g["away_team_id"]) for g in remaining if g["week"] != week]
    marks = clinch_marks(team_ids, schedule, spots, byes, by_points)

    teams = {}
    for t in team_ids:
        got = marks.get(t, [])
        if ELIMINATED in got:
            teams[t] = {"status": "eliminated", "lines": ["Eliminated"]}
            continue
        goal = next((g for g in (PLAYOFFS, BYE, TOP_SEED) if g not in got and (g != BYE or byes)), None)
        if goal is None:
            teams[t] = {"status": "clinched", "lines": [_locked(got)]}
            continue
        lines = []
        if got:
            lines.append(_locked(got))
        lines += _goal_lines(t, goal, wins, this_week, future, spots, byes, names) or ([] if got else [NOTHING_YET])
        teams[t] = {"status": "alive", "lines": lines}
    return {"week": week, "teams": teams}


def _locked(got: list[str]) -> str:
    if TOP_SEED in got:
        return "Locked in as the 1 seed"
    if BYE in got:
        return "Clinched a first-round bye"
    return "Clinched a playoff spot"


def _goal_lines(t, goal, wins, this_week, future, spots, byes, names) -> list[str]:
    mine = next((g for g in this_week if t in g), None)
    others = [g for g in this_week if g is not mine]
    if len(others) > MAX_OTHER_GAMES:
        return []
    cutoff = {PLAYOFFS: spots, BYE: byes, TOP_SEED: 1}[goal]

    def outcomes(my_win: bool | None):
        clinch, out = set(), set()
        for combo in product((0, 1), repeat=len(others)):
            w = dict(wins)
            if mine is not None:
                opponent = mine[1] if mine[0] == t else mine[0]
                w[t if my_win else opponent] += 1
            for (home, away), home_won in zip(others, combo):
                w[home if home_won else away] += 1
            place = _worst_place(t, w, future, cutoff)
            if place is not None and place <= cutoff:
                clinch.add(combo)
            if goal == PLAYOFFS and _eliminated(t, w, future, spots):
                out.add(combo)
        return clinch, out

    label = _GOAL_LABEL[goal]
    if mine is None:
        clinch, out = outcomes(None)
        lines = []
        if clinch:
            lines.append(f"Clinches {label}" + _if(_conditions(others, clinch, names), " this week"))
        if out:
            lines.append("Eliminated" + _if(_conditions(others, out, names), " this week"))
        return lines

    win_clinch, win_out = outcomes(True)
    loss_clinch, loss_out = outcomes(False)
    lines = []
    line = _either(_conditions(others, win_clinch, names), _conditions(others, loss_clinch, names))
    if line:
        lines.append(f"Clinches {label} {line}")
    line = _either(_conditions(others, win_out, names), _conditions(others, loss_out, names), win_first=False)
    if line:
        lines.append(f"Eliminated {line}")
    return lines


def _if(cond, always: str) -> str:
    if cond == "always":
        return always
    return f" if {cond}"


def _either(win, loss, win_first: bool = True) -> str | None:
    """One clause from the win and loss conditions ("always", None for
    never, or the condition text)."""
    if win is None and loss is None:
        return None
    if win == "always" and loss == "always":
        return "this week, win or lose"
    if win == loss:
        return f"if {win}, win or lose"
    parts = []
    for result, cond in (("a win", win), ("a loss", loss)) if win_first else (("a loss", loss), ("a win", win)):
        if cond is None:
            continue
        if cond == "always":
            parts.append(f"with {result}")
        else:
            parts.append(f"with {result} if {cond}")
    if not win_first and len(parts) == 2:
        parts[1] = "or even " + parts[1]
        return ", ".join(parts)
    return ", or ".join(parts)


def _conditions(games: list[tuple[int, int]], good: set[tuple], names: dict[int, str]) -> str | None:
    """The shortest result sets among `games` that guarantee every
    outcome is in `good`, as text: "always", None (no way), or e.g.
    "Bowmen beats Jeff or both Ian beats Niko and Ty beats Ed"."""
    if not good:
        return None
    if len(good) == 2 ** len(games):
        return "always"
    terms: list[dict[int, int]] = []
    covered: set[tuple] = set()
    for size in range(1, min(MAX_TERM_GAMES, len(games)) + 1):
        for idx in combinations(range(len(games)), size):
            for picks in product((0, 1), repeat=size):
                term = dict(zip(idx, picks))
                if any(all(term.get(i) == v for i, v in known.items()) for known in terms):
                    continue
                matching = {c for c in good if all(c[i] == v for i, v in term.items())}
                if len(matching) == 2 ** (len(games) - size):
                    terms.append(term)
                    covered |= matching
    if not terms or len(terms) > MAX_TERMS:
        return "it gets some help"
    parts = [[_beats(games[i], v, names) for i, v in sorted(term.items())] for term in terms]
    text = " or ".join(p[0] if len(p) == 1 else "both " + " and ".join(p) for p in parts)
    return text if covered == good else f"{text} (or other combinations)"


def _beats(game: tuple[int, int], home_won: int, names: dict[int, str]) -> str:
    home, away = game
    winner, loser = (home, away) if home_won else (away, home)
    return f"{names[winner]} beats {names[loser]}"
