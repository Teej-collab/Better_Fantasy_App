from app.domain import season_analytics as sa

SLOTS = {"QB": 1, "RB": 2, "WR": 2, "TE": 1, "RB/WR/TE": 1, "D/ST": 1, "K": 1, "BE": 6, "IR": 1}
TEAMS = [{"team_id": 1, "team_name": "A", "owner_id": 11}, {"team_id": 2, "team_name": "B", "owner_id": 22}]


def row(team, week, key, pos, slot, pts, name=None):
    return {"team_id": team, "week": week, "player_key": key, "player_name": name or key, "position": pos, "lineup_slot": slot, "points": pts}


def lineup(team, week, flex_pos="WR", extra=()):
    p = f"t{team}"
    return [
        row(team, week, f"{p}qb", "QB", "QB", 20.0),
        row(team, week, f"{p}rb1", "RB", "RB", 10.0),
        row(team, week, f"{p}rb2", "RB", "RB", 10.0),
        row(team, week, f"{p}wr1", "WR", "WR", 10.0),
        row(team, week, f"{p}wr2", "WR", "WR", 10.0),
        row(team, week, f"{p}te", "TE", "TE", 5.0),
        row(team, week, f"{p}fx", flex_pos, "RB/WR/TE", 5.0),
        row(team, week, f"{p}d", "D/ST", "D/ST", 5.0),  # `rosters` spells it D/ST
        row(team, week, f"{p}k", "K", "K", 5.0),
        *extra,
    ]


def score(team, week, pts, opp):
    return {"team_id": team, "week": week, "score": pts, "opp_score": opp}


def team(result, tid):
    return next(t for t in result["teams"] if t["team_id"] == tid)


def test_perfect_lineup_and_position_shares():
    rows = lineup(1, 1) + lineup(2, 1, flex_pos="RB")
    r = sa.compute(rows, [score(1, 1, 80, 80), score(2, 1, 80, 80)], TEAMS, SLOTS)
    a = team(r, 1)
    assert a["lineup"]["efficiency"] == 100.0
    assert a["lineup"]["perfect_weeks"] == 1
    assert a["lineup"]["left_on_bench"] == 0.0
    qb = next(p for p in a["positions"] if p["position"] == "QB")
    assert qb["points"] == 20.0 and qb["share"] == 25.0
    # Team A's flex was a WR, team B's an RB: A is +5 at WR against the league average.
    wr = next(p for p in a["positions"] if p["position"] == "WR")
    assert wr["vs_league"] == 2.5 and wr["rank"] == 1
    assert a["carried_by"] == "WR" and team(r, 2)["carried_by"] == "RB"
    # D/ST from `rosters` counts as DEF
    assert "DEF" in r["positions"]
    assert r["data_check"] == {"team_weeks": 2, "with_lineup": 2, "matches_scoreboard": 2}


def test_bench_loss_and_who_should_have_started():
    bench = [row(1, 1, "benchrb", "RB", "BE", 30.0, "Blake Corum"), row(1, 1, "backupqb", "QB", "BE", 18.0)]
    rows = lineup(1, 1, extra=bench) + lineup(2, 1)
    r = sa.compute(rows, [score(1, 1, 80, 90), score(2, 1, 90, 80)], TEAMS, SLOTS)
    a = team(r, 1)
    # Corum (30) replaces the 5-point flex: best is 105, 25 left on the bench.
    assert a["lineup"]["best_possible"] == 105.0
    assert a["lineup"]["left_on_bench"] == 25.0
    assert a["lineup"]["bench_losses"] == [{"week": 1, "score": 80.0, "best": 105.0, "opp_score": 90.0}]
    # The backup QB scored on the bench but never belonged in the lineup.
    assert a["players"]["should_have_started"]["name"] == "Blake Corum"
    assert a["players"]["should_have_started"]["points"] == 30.0


def test_player_who_did_not_play_is_never_in_the_best_lineup():
    rows = lineup(1, 1, extra=[row(1, 1, "hurt", "WR", "BE", None)]) + lineup(2, 1)
    rows[1]["points"] = None  # started an RB who didn't play
    r = sa.compute(rows, [score(1, 1, 70, 80), score(2, 1, 80, 70)], TEAMS, SLOTS)
    a = team(r, 1)
    assert a["lineup"]["points"] == 70.0
    assert a["lineup"]["best_possible"] == 70.0  # the flex WR can't move into RB, and the hurt WR has nothing to add


def test_flex_usage_counts_by_position():
    rows = lineup(1, 1, "RB") + lineup(1, 2, "RB") + lineup(1, 3, "TE") + [r for w in (1, 2, 3) for r in lineup(2, w)]
    scores = [score(t, w, 80, 80) for t in (1, 2) for w in (1, 2, 3)]
    r = sa.compute(rows, scores, TEAMS, SLOTS)
    flex = team(r, 1)["flex"][0]
    assert flex["slot"] == "RB/WR/TE" and flex["starts"] == 3 and flex["points"] == 15.0
    assert flex["by_position"] == [{"position": "RB", "starts": 2, "points": 10.0}, {"position": "TE", "starts": 1, "points": 5.0}]


def test_all_play_and_luck():
    teams = TEAMS + [{"team_id": 3, "team_name": "C", "owner_id": 33}, {"team_id": 4, "team_name": "D", "owner_id": 44}]
    # Team 1 scores second-most every week but always draws the top scorer.
    scores = []
    for w in (1, 2):
        scores += [score(1, w, 100, 120), score(2, w, 120, 100), score(3, w, 90, 80), score(4, w, 80, 90)]
    r = sa.compute([], scores, teams, SLOTS)
    luck = team(r, 1)["luck"]
    assert luck["record"] == {"wins": 0, "losses": 2, "ties": 0}
    assert luck["all_play"] == {"wins": 4, "losses": 2, "ties": 0, "pct": 66.7}
    assert luck["wins_above_expected"] == -1.3
    assert team(r, 1)["ranks"]["luck"] == 4
    # No lineups loaded: lineup numbers are absent, not zero.
    assert team(r, 1)["lineup"] is None and team(r, 1)["positions"] == []


def test_best_ball_league_has_no_lineup_grade():
    rows = lineup(1, 1) + lineup(2, 1)
    r = sa.compute(rows, [score(1, 1, 80, 80), score(2, 1, 80, 80)], TEAMS, SLOTS, lineups_automatic=True)
    assert team(r, 1)["lineup"] is None
    assert "efficiency" not in team(r, 1)["ranks"]
    assert team(r, 1)["positions"]  # positions still tell the story


def test_rows_outside_the_finished_weeks_are_ignored():
    rows = lineup(1, 1) + lineup(2, 1) + lineup(1, 2)  # week 2 isn't final
    r = sa.compute(rows, [score(1, 1, 80, 80), score(2, 1, 80, 80)], TEAMS, SLOTS)
    assert r["weeks"] == [1]
    assert team(r, 1)["lineup"]["weeks"] == 1


def test_infer_roster_slots_from_a_season_without_draft_config():
    rows = lineup(1, 1) + lineup(2, 1)
    rows = [r for r in rows if not (r["team_id"] == 2 and r["lineup_slot"] == "K")]  # B left K empty
    assert sa.infer_roster_slots(rows) == {"QB": 1, "RB": 2, "WR": 2, "TE": 1, "RB/WR/TE": 1, "D/ST": 1, "K": 1}
