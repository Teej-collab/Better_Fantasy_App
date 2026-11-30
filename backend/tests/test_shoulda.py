from app.domain import shoulda

SLOTS = {"QB": 1, "RB": 2, "WR": 2, "TE": 1, "RB/WR/TE": 1, "D/ST": 1, "K": 1, "BE": 6, "IR": 1}


def p(pid, pos, slot, pts, name=None):
    return {"player_id": pid, "position": pos, "lineup_slot": slot, "points_scored": pts, "player_name": name or pid}


def side(score, roster):
    return {"score": score, "roster": roster, "team_name": "t"}


def base(prefix):
    return [
        p(f"{prefix}qb", "QB", "QB", 20.0),
        p(f"{prefix}rb1", "RB", "RB", 10.0),
        p(f"{prefix}rb2", "RB", "RB", 10.0),
        p(f"{prefix}wr1", "WR", "WR", 10.0),
        p(f"{prefix}wr2", "WR", "WR", 10.0),
        p(f"{prefix}te", "TE", "TE", 5.0),
        p(f"{prefix}fx", "WR", "RB/WR/TE", 5.0),
        p(f"{prefix}d", "DEF", "D/ST", 5.0),
        p(f"{prefix}k", "K", "K", 5.0),
    ]


def test_one_swap_that_flips_it_is_one_leg_short():
    loser = base("l") + [p("lbench", "RB", "BE", 20.0, "Blake Corum")]
    loser[1]["points_scored"] = None  # started a player who didn't play
    loser[1]["player_name"] = "Saquon Barkley"
    winner = base("w")
    s = shoulda.summarize(side(70.0, loser), side(80.0, winner), SLOTS)
    assert s["loser"] == "home" and s["verdict"] == "one_leg"
    assert s["swap"] == {"bench_player": "Blake Corum", "started_player": "Saquon Barkley", "margin": 10.0}
    assert s["home"]["best"] == 90.0 and s["home"]["left"] == 20.0
    assert s["sitters"] == ["Blake Corum"]


def test_bench_that_needs_two_swaps_had_the_win():
    loser = base("l") + [p("b1", "WR", "BE", 14.0, "A"), p("b2", "RB", "BE", 14.0, "B")]
    s = shoulda.summarize(side(80.0, loser), side(90.0, base("w")), SLOTS)
    assert s["verdict"] == "bench_had_it"
    assert s["margin"] == 3.0
    assert sorted(s["sitters"]) == ["A", "B"]


def test_a_player_who_didnt_play_never_counts():
    loser = base("l") + [p("dnp", "DEF", "BE", None, "Chiefs")]
    loser[7]["points_scored"] = -2.0
    total, slots = shoulda.best_lineup(loser, SLOTS)
    assert slots["dnp"] == "BE"
    assert slots["ld"] == "D/ST"
    assert total == 73.0


def test_ties_and_missing_scores_say_nothing():
    assert shoulda.summarize(side(80.0, base("a")), side(80.0, base("b")), SLOTS) is None
    assert shoulda.summarize(side(None, base("a")), side(80.0, base("b")), SLOTS) is None


def test_write_up_fact_reads_like_a_parlay():
    loser = base("l") + [p("lbench", "RB", "BE", 20.0, "Blake Corum")]
    loser[1]["player_name"] = "Saquon Barkley"
    loser[1]["points_scored"] = 0.0
    s = shoulda.summarize(side(70.0, loser), side(80.0, base("w")), SLOTS)
    fact = shoulda.write_up_fact({"home": "Jeff", "away": "TJ"}, s)
    assert fact.startswith("One leg short")
    assert "Blake Corum over Saquon Barkley" in fact
