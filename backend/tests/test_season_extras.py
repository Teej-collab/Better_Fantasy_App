from app.domain import season_extras as ex

SLOTS = {"QB": 1, "RB": 1, "WR": 1, "BE": 3}


def p(key, pos, slot, pts, proj=None, team="KC", stats=None, name=None):
    return {"player_key": key, "player_name": name or key, "position": pos, "lineup_slot": slot,
            "points": pts, "projected": proj, "pro_team": team, "raw_stats": stats}


def s(team, week, score, opp, opp_score):
    return {"team_id": team, "week": week, "score": score, "opp_team_id": opp, "opp_score": opp_score}


def test_schedule_swap_plays_the_other_teams_opponents():
    # Week 1: 1 v 2, 3 v 4. Week 2: 1 v 3, 2 v 4.
    scores = [s(1, 1, 100, 2, 110), s(2, 1, 110, 1, 100), s(3, 1, 90, 4, 80), s(4, 1, 80, 3, 90),
              s(1, 2, 100, 3, 120), s(3, 2, 120, 1, 100), s(2, 2, 70, 4, 60), s(4, 2, 60, 2, 70)]
    r = ex.schedule_swap(scores, [1, 2, 3, 4])[1]
    assert r["own"] == {"team_id": 1, "wins": 0, "losses": 2, "ties": 0}
    # With team 4's schedule: week 1 vs 3 (90) → win; week 2 vs 2 (70) → win.
    assert r["best"] == {"team_id": 4, "wins": 2, "losses": 0, "ties": 0}
    # With team 2's schedule: week 1 team 2 played team 1, so 1 plays 2 (110) → loss; week 2 vs 4 (60) → win.
    assert next(x for x in r["by_schedule"] if x["team_id"] == 2) == {"team_id": 2, "wins": 1, "losses": 1, "ties": 0}
    assert r["better_schedules"] == 3  # every other schedule beats 0-2


def test_gut_call_against_the_projection_lineup():
    week = [p("qb", "QB", "QB", 20, 18), p("rb", "RB", "RB", 25, 8), p("wr", "WR", "WR", 10, 12),
            p("rb2", "RB", "BE", 5, 14)]  # projections wanted rb2 over rb: the gut call paid 20
    r = ex.gut_calls({(1, 1): week}, SLOTS)[1]
    assert r["calls"] == 1 and r["weeks"] == 1 and r["net"] == 20.0 and r["won"] == 1
    assert r["best"]["started"] == ["rb"] and r["best"]["over"] == ["rb2"]


def test_gut_calls_skip_weeks_without_real_projections():
    week = [p("qb", "QB", "QB", 20, 0), p("rb", "RB", "RB", 25, 0), p("wr", "WR", "WR", 10, 0), p("rb2", "RB", "BE", 5, 0)]
    assert ex.gut_calls({(1, 1): week}, SLOTS)[1] is None


def test_dead_start_and_the_bench_player_who_would_have_played():
    week = [p("qb", "QB", "QB", 20, 18), p("rb", "RB", "RB", None, 0, name="On Bye"), p("wr", "WR", "WR", 0, 0, name="Ruled Out"),
            p("rb2", "RB", "BE", 11, 9), p("wr2", "WR", "BE", 7, 6), p("bust", "WR", "WR", 0, 9)]
    r = ex.dead_starts({(1, 3): week})[1]
    assert r["count"] == 2 and r["points_lost"] == 18.0  # "bust" played and scored 0: a dud, not a dead start
    assert [x["name"] for x in r["players"]] == ["On Bye", "Ruled Out"]


def test_close_games_under_ten():
    r = ex.close_games([s(1, 1, 100, 2, 95), s(1, 2, 80, 3, 89.9), s(1, 3, 120, 4, 90)])
    assert r[1] == {"wins": 1, "losses": 1}


def test_nfl_exposure_and_touchdown_share():
    week = [p("qb", "QB", "QB", 20, team="DET", stats={"pass_td": 2}), p("rb", "RB", "RB", 12, team="DET", stats={"rush_td": 1}),
            p("wr", "WR", "WR", 8, team="KC", stats={"rec_td": 0}), p("b", "WR", "BE", 30, team="SF", stats={"rec_td": 3})]
    nfl = ex.nfl_exposure({(1, 1): week})[1]
    assert nfl["top"][0] == {"team": "DET", "points": 32.0, "share": 80.0}
    td = ex.touchdown_share({(1, 1): week}, {"pass_td": 4, "rush_td": 6, "rec_td": 6})[1]
    assert td == {"td_points": 14.0, "share": 35.0, "touchdowns": 3}  # the benched WR's TDs don't count
    no_stats = [p("qb", "QB", "QB", 20)]
    assert ex.touchdown_share({(1, 1): no_stats}, {})[1] is None


def test_team_building_dna_draft_waivers_and_trades():
    lineups = {
        (1, 1): [p("a", "QB", "QB", 20), p("b", "RB", "RB", 10), p("c", "WR", "WR", 5)],
        (1, 2): [p("a", "QB", "QB", 20), p("t", "RB", "RB", 15), p("c", "WR", "WR", 5)],
        (2, 1): [p("x", "QB", "QB", 30), p("b2", "RB", "RB", 2)],
        (2, 2): [p("x", "QB", "QB", 30), p("b", "RB", "RB", 4)],
    }
    draft = [
        {"team_id": 1, "player_key": "a", "name": "A", "position": "QB", "round": 1, "pick_number": 1, "is_keeper": False},
        {"team_id": 2, "player_key": "x", "name": "X", "position": "QB", "round": 1, "pick_number": 2, "is_keeper": False},
        {"team_id": 1, "player_key": "b", "name": "B", "position": "RB", "round": 2, "pick_number": 3, "is_keeper": False},
        {"team_id": 2, "player_key": "b2", "name": "B2", "position": "RB", "round": 2, "pick_number": 4, "is_keeper": False},
    ]
    moves = [
        {"team_id": 1, "kind": "add", "player_key": "c", "name": "C", "position": "WR", "bid": 12, "partner_team_id": None, "trade_key": None, "week": 1},
        {"team_id": 1, "kind": "drop", "player_key": "z", "name": "Z", "position": "WR", "bid": None, "partner_team_id": None, "trade_key": None, "week": 1},
        {"team_id": 1, "kind": "trade_in", "player_key": "t", "name": "T", "position": "RB", "bid": None, "partner_team_id": 2, "trade_key": "k1", "week": 2},
        {"team_id": 2, "kind": "trade_out", "player_key": "t", "name": "T", "position": "RB", "bid": None, "partner_team_id": 1, "trade_key": "k1", "week": 2},
        {"team_id": 2, "kind": "trade_in", "player_key": "b", "name": "B", "position": "RB", "bid": None, "partner_team_id": 1, "trade_key": "k1", "week": 2},
        {"team_id": 1, "kind": "trade_out", "player_key": "b", "name": "B", "position": "RB", "bid": None, "partner_team_id": 2, "trade_key": "k1", "week": 2},
    ]
    r = ex.team_building(lineups, draft, moves, [1, 2])
    assert r["dna"][1]["points"] == {"draft": 50.0, "pickup": 10.0, "trade": 15.0, "unrecorded": 0.0}
    assert r["dna"][1]["drafted"] == 2 and r["dna"][1]["still_rostered"] == 1  # B was traded away
    d1 = r["draft"][1]
    # Round 1 average 50: A (40) is -10; round 2 average 6: B gave team 1 10 → +4.
    assert [x["vs_round"] for x in d1["by_round"]] == [-10.0, 4.0]
    assert d1["best"]["name"] == "B" and d1["rank"] == 2 and r["draft"][2]["rank"] == 1
    w = r["waivers"][1]
    assert (w["adds"], w["drops"], w["points"], w["faab_spent"], w["best"]["name"]) == (1, 1, 10.0, 12, "C")
    assert len(r["ledger"]) == 1
    sides = {s_["team_id"]: s_ for s_ in r["ledger"][0]["sides"]}
    assert sides[1]["points"] == 15.0 and sides[2]["points"] == 4.0 and sides[1]["net"] == 11.0
    assert r["ledger"][0]["winner"] == 1 and r["trades"][2] == {"trades": 1, "net": -11.0}


def test_keepers_stay_out_of_round_values_and_a_bust_must_miss():
    lineups = {(1, 1): [p("k", "RB", "RB", 50), p("a", "QB", "QB", 30)], (2, 1): [p("x", "QB", "QB", 10)]}
    draft = [
        {"team_id": 1, "player_key": "a", "name": "A", "position": "QB", "round": 1, "pick_number": 1, "is_keeper": False},
        {"team_id": 2, "player_key": "x", "name": "X", "position": "QB", "round": 1, "pick_number": 2, "is_keeper": False},
        {"team_id": 1, "player_key": "k", "name": "Kept", "position": "RB", "round": 16, "pick_number": 31, "is_keeper": True},
    ]
    d = ex.team_building(lineups, draft, [], [1, 2])["draft"]
    assert d[1]["keepers"][0]["name"] == "Kept" and d[1]["keepers"][0]["vs_round"] is None
    assert d[1]["best"]["name"] == "A" and d[1]["bust"] is None  # A beat round 1
    assert d[2]["bust"]["name"] == "X" and d[2]["best"] is None


def test_no_draft_on_file_means_no_draft_sections():
    r = ex.team_building({(1, 1): [p("a", "QB", "QB", 20)]}, [], [], [1])
    assert r["dna"][1] is None and r["draft"][1] is None


def test_career_head_to_head_and_titles():
    def team(owner, wins, losses):
        return {"owner_id": owner, "team_name": f"T{owner}", "carried_by": "RB", "ranks": {"points_for": 1},
                "lineup": {"efficiency": 90.0}, "luck": {"record": {"wins": wins, "losses": losses, "ties": 0},
                "all_play": {"wins": wins, "losses": losses, "ties": 0, "pct": 50.0}, "wins_above_expected": 0.5},
                "weekly": {"average": 100.0, "games": wins + losses}}
    seasons = [{"season": 2024, "teams": [team(1, 2, 0), team(2, 0, 2)]}, {"season": 2025, "teams": [team(1, 1, 1), team(2, 1, 1)]}]
    games = [{"a_owner": 1, "b_owner": 2, "a_score": 100, "b_score": 90}, {"a_owner": 2, "b_owner": 1, "a_score": 100, "b_score": 95},
             {"a_owner": 1, "b_owner": 2, "a_score": 110, "b_score": 80}]
    out = {m["owner_id"]: m for m in ex.career(seasons, games, {2024: 1}, {(2024, 1): 1})}
    assert out[1]["titles"] == 1 and out[1]["record"] == {"wins": 3, "losses": 1, "ties": 0}
    assert out[1]["head_to_head"] == [{"owner_id": 2, "wins": 2, "losses": 1, "ties": 0}]
    assert out[1]["owns"]["owner_id"] == 2 and out[2]["owned_by"]["owner_id"] == 1
    assert out[1]["seasons"][0]["champion"] is True and out[1]["seasons"][0]["finish"] == 1
