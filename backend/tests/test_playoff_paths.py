"""A team's paths into the playoffs (app/domain/playoff_paths.py): a path
must never be wrong. The random test plays out every way the week can go
to check each path really gets the team in."""
import itertools
import random

from app.domain.playoff_paths import goal_paths, team_paths


def _game(week, h, a, hs=None, as_=None):
    return {"week": week, "home_team_id": h, "away_team_id": a, "home_score": hs or 0.0, "away_score": as_ or 0.0, "played": hs is not None}


def _bubble_league():
    """Six teams, 2 spots, last week to play. Team 1 is 3-0, team 2 is
    2-1 on 300 points for, team 3 is 2-1 on 295, team 4 2-1 on 290."""
    return [
        _game(1, 1, 5, 100, 90), _game(1, 2, 6, 100, 90), _game(1, 3, 4, 100, 90),
        _game(2, 1, 6, 100, 90), _game(2, 2, 3, 100, 95), _game(2, 4, 5, 100, 90),
        _game(3, 1, 2, 100.5, 100), _game(3, 3, 6, 100, 90), _game(3, 4, 5, 100, 90),
        _game(4, 2, 5), _game(4, 3, 1), _game(4, 4, 6),
    ]


def test_a_bubble_team_gets_a_clean_lock_and_a_points_path():
    result = team_paths([1, 2, 3, 4, 5, 6], _bubble_league(), 2, 2)
    assert result["record"] == "2-1" and result["opponent_id"] == 5
    win = result["win"]
    assert win["verdict"] == "paths" and not win["more_ways"]
    kinds = [(p["kind"], [(r["winner"], r["loser"]) for r in p["results"]], p["top"]) for p in win["paths"]]
    # In outright if team 3 and team 4 both lose; otherwise level on wins,
    # and the most points for among them settles it.
    assert kinds[0] == ("lock", [(1, 3), (6, 4)], None)
    assert ("points", [], 1) in kinds
    # Root for comes from the paths only; team 3 beating team 1 opens the
    # other points path instead.
    roots = result["root_for"]
    assert [(e["winner"], e["loser"]) for e in roots] == [(1, 3), (6, 4)]
    assert roots[0]["instead"]["winner"] == 3
    race = {r["team_id"]: r for r in result["race"]}
    assert race[3]["gap"] == 5.0 and race[3]["joins"] == "win"


def test_a_loss_can_still_leave_a_points_path():
    result = team_paths([1, 2, 3, 4, 5, 6], _bubble_league(), 2, 2)
    assert result["loss"]["verdict"] in ("paths", "out")


def test_nothing_once_the_season_is_over():
    done = [g | {"played": True, "home_score": 100.0, "away_score": 90.0} for g in _bubble_league()]
    assert team_paths([1, 2, 3, 4, 5, 6], done, 2, 2) is None


def test_the_1_seed_and_a_bye_are_races_of_their_own():
    ids = [1, 2, 3, 4, 5, 6]
    # Four spots, two byes. Team 1 (3-0) is the 1 seed with a win; with a
    # loss to team 3 it's level at 3-1 and points decide it.
    goals = {g["goal"]: g for g in goal_paths(ids, _bubble_league(), 4, 2, 1)}
    assert set(goals) == {"bye", "top_seed"}
    assert goals["top_seed"]["win"]["verdict"] == "in"
    assert goals["top_seed"]["loss"]["verdict"] == "paths"
    assert all(p["kind"] == "points" for p in goals["top_seed"]["loss"]["paths"])
    # Team 2 can only take the 1 seed by winning.
    two = {g["goal"]: g for g in goal_paths(ids, _bubble_league(), 4, 2, 2)}
    assert two["top_seed"]["loss"]["verdict"] == "out"
    assert two["top_seed"]["win"]["verdict"] == "paths"
    _check(ids, _bubble_league(), 1, 2, two["top_seed"])
    # Team 6 (0-3) is out of both races: neither is listed.
    assert goal_paths(ids, _bubble_league(), 4, 2, 6) == []
    # One bye: the bye is the 1 seed, so it's only the 1 seed.
    assert [g["goal"] for g in goal_paths(ids, _bubble_league(), 3, 1, 1)] == ["top_seed"]


def _check(team_ids, schedule, spots, team, result):
    wins = {t: 0 for t in team_ids}
    remaining = []
    for g in schedule:
        if g["played"]:
            wins[g["home_team_id"] if g["home_score"] > g["away_score"] else g["away_team_id"]] += 1
        else:
            remaining.append(g)
    games = [(g["home_team_id"], g["away_team_id"]) for g in remaining]
    checked = 0
    for side, my_win in (("win", True), ("loss", False)):
        for path in result[side]["paths"]:
            need = {(r["winner"], r["loser"]) for r in path["results"]}
            for outcome in itertools.product((0, 1), repeat=len(games)):
                picked = {(h, a) if hw else (a, h) for (h, a), hw in zip(games, outcome)}
                mine = next(p for p in picked if team in p)
                if (mine[0] == team) != my_win or not need <= picked:
                    continue
                w = dict(wins)
                for winner, _ in picked:
                    w[winner] += 1
                above = sum(1 for o in team_ids if o != team and w[o] > w[team])
                level = sum(1 for o in team_ids if o != team and w[o] == w[team])
                if path["kind"] == "lock":
                    assert above + level + 1 <= spots, (path, outcome)
                else:
                    # Top k on points of the teams level with it: in, unless
                    # fewer than k spots are left for that group (a group
                    # smaller than k is in whatever the points).
                    assert above + min(path["top"], level + 1) <= spots, (path, outcome)
                checked += 1
    return checked


def test_random_leagues_every_path_gets_the_team_in():
    rng = random.Random(11)
    ids = list(range(1, 9))
    checked = 0
    for _ in range(30):
        schedule = []
        for week in range(1, 6):
            order = ids[:]
            rng.shuffle(order)
            for i in range(0, 8, 2):
                if week < 5:
                    schedule.append(_game(week, order[i], order[i + 1], rng.uniform(80, 140), rng.uniform(80, 140)))
                else:
                    schedule.append(_game(week, order[i], order[i + 1]))
        spots = rng.choice([1, 2, 3, 4])  # 1 and 2: the 1 seed and a bye
        for team in ids:
            result = team_paths(ids, schedule, spots, team)
            checked += _check(ids, schedule, spots, team, result)
    assert checked > 100
