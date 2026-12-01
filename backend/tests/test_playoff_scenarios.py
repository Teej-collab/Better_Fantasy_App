"""This week's playoff scenarios (app/domain/playoff_scenarios.py): a line
must never be wrong. The random test plays out every way the rest of the
season can go to check each "with a win" / "with a loss" line."""
import itertools
import random

from app.domain.clinch import bye_count
from app.domain.playoff_scenarios import NOTHING_YET, week_scenarios

NAMES = {1: "Ian", 2: "Niko", 3: "Bowmen", 4: "Jeff"}


def _game(week, h, a, hs=None, as_=None):
    return {"week": week, "home_team_id": h, "away_team_id": a, "home_score": hs or 0.0, "away_score": as_ or 0.0, "played": hs is not None}


def _four_team_league():
    # Ian 2-0, Niko 1-1, Bowmen 1-1, Jeff 0-2; last week Ian-Jeff, Niko-Bowmen.
    return [
        _game(1, 1, 2, 100, 90), _game(1, 3, 4, 100, 90),
        _game(2, 1, 3, 100, 90), _game(2, 2, 4, 100, 90),
        _game(3, 1, 4), _game(3, 2, 3),
    ]


def test_last_week_with_two_spots():
    result = week_scenarios(NAMES, _four_team_league(), 2, 0, False)
    assert result["week"] == 3
    lines = {NAMES[t]: v["lines"] for t, v in result["teams"].items()}
    assert lines["Ian"] == ["Clinched a playoff spot", "Clinches the 1 seed with a win"]
    assert lines["Niko"] == ["Clinches a playoff spot with a win", "Eliminated with a loss"]
    assert lines["Bowmen"] == ["Clinches a playoff spot with a win", "Eliminated with a loss"]
    assert lines["Jeff"] == ["Eliminated"]
    assert result["teams"][4]["status"] == "eliminated"


def test_nothing_said_once_the_season_is_over_or_by_points():
    done = [g | {"played": True, "home_score": 100.0, "away_score": 90.0} for g in _four_team_league()]
    assert week_scenarios(NAMES, done, 2, 0, False) is None
    assert week_scenarios(NAMES, _four_team_league(), 2, 0, True) is None


def test_a_tied_game_means_no_scenarios():
    schedule = _four_team_league()
    schedule[0] = _game(1, 1, 2, 95, 95)
    assert week_scenarios(NAMES, schedule, 2, 0, False) is None


def test_missing_scores_in_an_old_week_means_no_scenarios():
    schedule = _four_team_league()
    schedule[1] = _game(1, 3, 4)  # week 1 never synced, week 2 has scores
    assert week_scenarios(NAMES, schedule, 2, 0, False) is None


def _places(names, schedule, team, this_week_result):
    """Brute force over every remaining outcome where `team` gets
    `this_week_result` ("win"/"loss"): its worst place (level counted
    ahead) and best place (level counted behind)."""
    wins = {t: 0 for t in names}
    remaining = []
    for g in schedule:
        if g["played"]:
            wins[g["home_team_id"] if g["home_score"] > g["away_score"] else g["away_team_id"]] += 1
        else:
            remaining.append(g)
    week = min(g["week"] for g in remaining)
    worst, best = 0, len(names)
    for outcome in itertools.product((0, 1), repeat=len(remaining)):
        w = dict(wins)
        skip = False
        for g, home_won in zip(remaining, outcome):
            winner = g["home_team_id"] if home_won else g["away_team_id"]
            if g["week"] == week and team in (g["home_team_id"], g["away_team_id"]):
                if (winner == team) != (this_week_result == "win"):
                    skip = True
            w[winner] += 1
        if skip:
            continue
        worst = max(worst, 1 + sum(1 for o in names if o != team and w[o] >= w[team]))
        best = min(best, 1 + sum(1 for o in names if o != team and w[o] > w[team]))
    return worst, best


def test_random_leagues_lines_are_always_true():
    rng = random.Random(7)
    names = {i: f"T{i}" for i in range(1, 7)}
    checked = 0
    for _ in range(40):
        ids = list(names)
        schedule = []
        played_weeks = rng.randint(2, 5)
        for week in range(1, 8):
            rng.shuffle(ids)
            for i in range(0, 6, 2):
                if week <= played_weeks:
                    schedule.append(_game(week, ids[i], ids[i + 1], rng.uniform(80, 140), rng.uniform(80, 140)))
                else:
                    schedule.append(_game(week, ids[i], ids[i + 1]))
        spots = rng.choice([3, 4])
        result = week_scenarios(names, schedule, spots, bye_count(spots), False)
        for t, v in result["teams"].items():
            for line in v["lines"]:
                if line == "Clinches a playoff spot with a win":
                    assert _places(names, schedule, t, "win")[0] <= spots
                    checked += 1
                elif line == "Eliminated with a loss":
                    assert _places(names, schedule, t, "loss")[1] > spots
                    checked += 1
                elif line == "Eliminated":
                    assert _places(names, schedule, t, "win")[1] > spots
                    checked += 1
            if v["status"] == "alive" and NOTHING_YET not in v["lines"]:
                assert any(line.startswith(("Clinche", "Eliminated")) for line in v["lines"])
    assert checked > 20
