from app.domain.league_hub import describe_move, playoff_line, scoring_summary


def _world(status="live", winner=None, scores=(None, None), title_winner=None):
    return {
        "status": status,
        "teams": [
            {"team_id": 1, "owner_id": 10, "name": "TJ"},
            {"team_id": 2, "owner_id": 20, "name": "Jimmy"},
        ],
        "games": [
            {"code": "SF1", "bracket": "winners", "round": 1, "label": "Semifinal 1", "places": None, "weeks": [14, 15],
             "team_a_id": 1, "team_b_id": 2, "score_a": scores[0], "score_b": scores[1], "winner_team_id": winner},
            {"code": "F", "bracket": "winners", "round": 2, "label": "Championship", "places": [1, 2], "weeks": [16, 17],
             "team_a_id": None, "team_b_id": None, "score_a": None, "score_b": None, "winner_team_id": title_winner},
        ],
    }


def test_playoff_line_before_kickoff_names_the_game_and_weeks():
    assert playoff_line(_world(), 10) == {"title": "Semifinal vs Jimmy", "detail": "Weeks 14–15 · the bracket, Your Path and What-If"}


def test_playoff_line_once_scoring_shows_the_running_score():
    assert playoff_line(_world(scores=(62.4, 58.1)), 10)["detail"] == "62.4–58.1"


def test_playoff_line_after_the_title_game():
    assert playoff_line(_world(title_winner=1), 10)["title"] == "You won the title"
    assert playoff_line(_world(title_winner=1), 20)["title"] == "TJ won it all"


def test_playoff_line_is_none_before_the_bracket():
    assert playoff_line(_world(status="projected"), 10) is None
    assert playoff_line(None, 10) is None


def test_describe_move_and_scoring_summary():
    assert describe_move({"kind": "roster", "owner_name": "Niko", "added_player_name": "Keenan Allen", "source": "waiver"}) == {
        "title": "Niko added Keenan Allen", "detail": "Off waivers"}
    assert describe_move({"kind": "trade", "proposing_owner_name": "Niko", "receiving_owner_name": "Clay"})["detail"] == "Latest trade"
    assert scoring_summary({"rec": 1, "pass_td": 4, "fg_yds": 0.1}) == ["PPR", "4-pt passing TDs", "FGs by distance"]
