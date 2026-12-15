"""One playoff game, whole (app/domain/playoff_game.py): week one of a
two-week semifinal is halftime, not a final."""
from app.domain import playoff_game

# The real report, 2026-12-13: Niko (1) scored 89.68 in week 14 with
# nobody left; Bailey (2) had 101.7 with one player to go, projected 108.8.
# Week 15 still to play.
GAME = {
    "label": "Semifinal",
    "winner_team_id": None,
    "weeks": [14, 15],
    "legs": [
        {"week": 14, "home_team_id": 1, "away_team_id": 2, "home_score": 89.68, "away_score": 101.7},
        {"week": 15, "home_team_id": 1, "away_team_id": 2, "home_score": 0, "away_score": 0},
    ],
}
PPG = {1: 115.0, 2: 110.0}


def test_week_one_of_two_is_halftime_not_a_loss():
    f = playoff_game.frame(
        GAME, 14, 1, 2,
        {"score": 89.68, "projected": 89.68, "share": 0.0},
        {"score": 101.7, "projected": 108.82, "share": 0.1},
        PPG, 25.0,
    )
    assert (f["label"], f["leg"], f["legs"]) == ("Semifinal", 1, 2)
    assert f["my_total"] == 89.68 and f["opponent_total"] == 101.7
    assert f["my_projected_total"] == 89.68 + 115.0
    assert f["opponent_projected_total"] == 108.82 + 110.0
    assert 20 < f["win_probability"] < 50


def test_week_two_carries_week_ones_points():
    f = playoff_game.frame(
        GAME, 15, 1, 2,
        {"score": 60.0, "projected": 120.0, "share": 0.5},
        {"score": 40.0, "projected": 100.0, "share": 0.6},
        PPG, 25.0,
    )
    assert (f["leg"], f["weeks_after"]) == (2, 0)
    assert f["my_total"] == 149.68 and f["opponent_total"] == 141.7
    assert f["my_projected_total"] == 209.68 and f["opponent_projected_total"] == 201.7
    assert f["win_probability"] > 50


def test_from_the_other_side_the_chances_add_to_100():
    mine = {"score": 89.68, "projected": 89.68, "share": 0.0}
    theirs = {"score": 101.7, "projected": 108.82, "share": 0.1}
    a = playoff_game.frame(GAME, 14, 1, 2, mine, theirs, PPG, 25.0)
    b = playoff_game.frame(GAME, 14, 2, 1, theirs, mine, PPG, 25.0)
    assert abs(a["win_probability"] + b["win_probability"] - 100) < 0.2


def test_a_decided_game_is_exact():
    f = playoff_game.frame({**GAME, "winner_team_id": 2}, 15, 1, 2, {"score": 90}, {"score": 100}, PPG, 25.0)
    assert f["win_probability"] == 0.0


def test_never_certain_while_undecided():
    assert playoff_game.chance(300, 0, 100, 0, 25.0) == 99.9


PG = {
    "label": "Semifinal", "leg": 1, "legs": 2, "weeks": [14, 15], "weeks_after": 1,
    "home_prior": 0.0, "away_prior": 0.0, "home_total": 89.68, "away_total": 101.7,
    "home_projected_total": 204.68, "away_projected_total": 211.7,
}


def test_the_writers_are_told_its_halftime():
    facts = " ".join(playoff_game.story_facts(PG, "Niko", "Bailey", final=True))
    assert "week 1 of 2" in facts and "NOT OVER" in facts
    assert "Bailey leads Niko by 12.02" in facts


def test_the_last_week_is_decided_on_the_combined_score():
    pg = {**PG, "leg": 2, "weeks_after": 0, "home_prior": 89.68, "away_prior": 101.7, "home_total": 209.68, "away_total": 201.7}
    facts = " ".join(playoff_game.story_facts(pg, "Niko", "Bailey", final=True))
    assert "Niko wins the semifinal and advances by 7.98" in facts


def test_a_one_week_game_needs_nothing():
    assert playoff_game.story_facts({**PG, "legs": 1, "weeks": [14]}, "A", "B", final=True) == []
    assert playoff_game.story_facts(None, "A", "B", final=True) == []


def test_week_one_push_is_halftime_not_a_loss():
    from app.notifications import formatter
    p = formatter.playoff_halftime("Semifinal", 1, 2, "JG Wentworth", 89.68, 101.7, 5)
    assert "trail JG Wentworth by 12.0" in p["title"] and "One week to go" in p["body"]
