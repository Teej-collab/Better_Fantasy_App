import pytest

from app.domain import league_history as lh
from tests.conftest import TEST_SEASON


# ------------------------------------------------------------------ ESPN
# Shapes copied from real mDraftDetail / mTransactions2 responses (2026-12-07).

def espn_item(kind, player, frm, to):
    return {"type": kind, "playerId": player, "fromTeamId": frm, "toTeamId": to, "fromLineupSlotId": -1, "toLineupSlotId": 20}


def espn_tx(tid, kind, items, status="EXECUTED", period=3, bid=0):
    return {"id": tid, "type": kind, "status": status, "scoringPeriodId": period, "teamId": 1,
            "bidAmount": bid, "proposedDate": 1693867765062, "items": items}


def test_espn_draft_with_keepers_and_auction_price():
    draft = {"draftDetail": {"drafted": True, "picks": [
        {"overallPickNumber": 1, "roundId": 1, "roundPickNumber": 1, "teamId": 3, "playerId": 4262921, "keeper": False, "bidAmount": 0},
        {"overallPickNumber": 2, "roundId": 1, "roundPickNumber": 2, "teamId": 5, "playerId": 3117251, "keeper": True, "bidAmount": 41},
    ]}}
    picks = lh.parse_espn_draft(draft)
    assert picks[0] == {"pick_number": 1, "round": 1, "round_pick": 1, "team": 3, "player": "4262921", "is_keeper": False, "price": None}
    assert picks[1]["is_keeper"] is True and picks[1]["price"] == 41
    assert lh.parse_espn_draft({"draftDetail": {"drafted": False}}) == []


def test_espn_moves_keep_only_executed_and_split_adds_drops():
    txs = [
        espn_tx("w1", "WAIVER", [espn_item("ADD", 10, 0, 4), espn_item("DROP", 11, 4, 0)], bid=7),
        espn_tx("f1", "FREEAGENT", [espn_item("ADD", 12, 0, 2)], bid=3),
        espn_tx("r1", "ROSTER", [espn_item("DROP", 13, 6, 0), {"type": "LINEUP", "playerId": 14, "fromTeamId": 6, "toTeamId": 6}]),
        espn_tx("x1", "WAIVER", [espn_item("ADD", 15, 0, 4)], status="FAILED_INVALIDPLAYERSOURCE"),
        espn_tx("w1", "WAIVER", [espn_item("ADD", 10, 0, 4)], bid=7),  # same transaction from another scoring period
    ]
    moves, hidden = lh.parse_espn_transactions(txs)
    got = [(m["kind"], m["via"], m["team"], m["player"], m["bid"]) for m in moves]
    assert got == [
        ("add", "waiver", 4, "10", 7), ("drop", "drop", 4, "11", None),
        ("add", "free_agent", 2, "12", None),  # a free agent add never carries a bid
        ("drop", "drop", 6, "13", None),
    ]
    assert hidden == 0


def test_espn_trade_with_players():
    tx = espn_tx("t1", "TRADE_PROPOSAL", [espn_item("TRADE", 20, 7, 1), espn_item("TRADE", 21, 1, 7)])
    moves, hidden = lh.parse_espn_transactions([tx, {"id": "a1", "type": "TRADE_ACCEPT", "items": []}])
    assert hidden == 0
    assert {(m["kind"], m["team"], m["player"], m["partner"]) for m in moves} == {
        ("trade_in", 1, "20", 7), ("trade_out", 7, "20", 1), ("trade_in", 7, "21", 1), ("trade_out", 1, "21", 7),
    }


def test_past_season_trade_is_read_from_weekly_rosters():
    # ESPN kept the accept but not the players (real 2023 shape).
    moves, hidden = lh.parse_espn_transactions([
        {"id": "a1", "type": "TRADE_ACCEPT", "items": [], "scoringPeriodId": 6},
        espn_tx("w1", "WAIVER", [espn_item("ADD", 30, 0, 3)], period=6),
    ])
    assert hidden == 1
    weekly = {
        5: {"cousins": 6, "stroud": 2, "30": 9, "stay": 1},
        6: {"cousins": 2, "stroud": 6, "30": 3, "stay": 1},  # 30 moved by a waiver add, not a trade
    }
    traded = lh.infer_trades(weekly, moves)
    assert {(m["kind"], m["player"], m["team"], m["partner"], m["week"]) for m in traded} == {
        ("trade_in", "cousins", 2, 6, 6), ("trade_out", "cousins", 6, 2, 6),
        ("trade_in", "stroud", 6, 2, 6), ("trade_out", "stroud", 2, 6, 6),
    }
    assert len({m["source_id"] for m in traded}) == 1  # one trade, both sides


# ---------------------------------------------------------------- Sleeper

def test_sleeper_picks_round_pick_and_auction_amount():
    picks = lh.parse_sleeper_picks([
        {"round": 1, "pick_no": 1, "draft_slot": 1, "roster_id": 5, "player_id": "9221", "is_keeper": None, "metadata": {"first_name": "Jahmyr", "last_name": "Gibbs", "position": "RB"}},
        {"round": 2, "pick_no": 4, "draft_slot": 3, "roster_id": 2, "player_id": "4046", "is_keeper": True, "metadata": {"amount": "12"}},
        {"round": 1, "pick_no": 3, "draft_slot": 3, "roster_id": 2, "player_id": None},
    ])
    assert picks[0]["name"] == "Jahmyr Gibbs" and picks[0]["round_pick"] == 1 and picks[0]["team"] == 5
    assert picks[1]["round_pick"] == 1 and picks[1]["is_keeper"] is True and picks[1]["price"] == 12
    assert len(picks) == 2


def test_sleeper_waiver_bid_and_trade_partners():
    moves = lh.parse_sleeper_transactions([
        {"transaction_id": "1", "type": "waiver", "status": "complete", "leg": 1, "adds": {"4993": 6}, "drops": {"12493": 6}, "settings": {"waiver_bid": 5}, "created": 1789416334411},
        {"transaction_id": "2", "type": "waiver", "status": "failed", "leg": 1, "adds": {"1": 6}, "drops": None, "settings": {"waiver_bid": 50}},
        {"transaction_id": "3", "type": "trade", "status": "complete", "leg": 4, "adds": {"12517": 7, "2133": 9}, "drops": {"12517": 9, "2133": 7}, "created": 1790833055579},
        {"transaction_id": "4", "type": "free_agent", "status": "complete", "leg": 2, "adds": None, "drops": {"77": 3}},
    ])
    got = {(m["source_id"], m["kind"], m["via"], m["team"], m["player"], m["bid"], m["partner"]) for m in moves}
    assert got == {
        ("1", "add", "waiver", 6, "4993", 5, None), ("1", "drop", "drop", 6, "12493", None, None),
        ("3", "trade_in", "trade", 7, "12517", None, 9), ("3", "trade_out", "trade", 9, "12517", None, 7),
        ("3", "trade_in", "trade", 9, "2133", None, 7), ("3", "trade_out", "trade", 7, "2133", None, 9),
        ("4", "drop", "drop", 3, "77", None, None),
    }


# --------------------------------------------------------------- writing

@pytest.mark.asyncio
async def test_write_season_resolves_teams_players_and_replaces(pool):
    async with pool.acquire() as conn:
        owner = await conn.fetchval(
            "INSERT INTO owners (espn_member_id, display_name) VALUES ('test-history-owner', 'H') RETURNING owner_id"
        )
        team = await conn.fetchval(
            "INSERT INTO teams_by_season (season, espn_team_id, owner_id, team_name) VALUES ($1, 901, $2, 'Hist') RETURNING id",
            TEST_SEASON, owner,
        )
        await conn.execute(
            "INSERT INTO players (sleeper_player_id, full_name, position, espn_player_id) VALUES ('test_hist_p1', 'Known Guy', 'WR', 990001) "
            "ON CONFLICT (sleeper_player_id) DO NOTHING"
        )
        try:
            picks = [{"pick_number": 1, "round": 1, "round_pick": 1, "team": 901, "player": "990001", "is_keeper": False, "price": None},
                     {"pick_number": 2, "round": 1, "round_pick": 2, "team": 999, "player": "990001", "is_keeper": False, "price": None}]
            moves = [{"week": 2, "at": None, "source_id": "s1", "team": 901, "kind": "add", "via": "waiver", "player": "990002", "bid": None, "partner": None}]
            r = await lh.write_season(conn, 1, TEST_SEASON, "espn", picks, moves, {"990002": {"name": "Gone Guy", "position": "RB"}})
            assert r == {"picks": 1, "moves": {"add": 1}, "skipped_unknown_team": 1, "players_unmatched": 1}
            pick = await conn.fetchrow("SELECT * FROM history_draft_picks WHERE season = $1", TEST_SEASON)
            assert (pick["team_id"], pick["sleeper_player_id"], pick["player_name"], pick["player_key"]) == (team, "test_hist_p1", "Known Guy", "test_hist_p1")
            move = await conn.fetchrow("SELECT * FROM history_moves WHERE season = $1", TEST_SEASON)
            assert (move["player_key"], move["sleeper_player_id"], move["player_name"], move["position"]) == ("espn:990002", None, "Gone Guy", "RB")
            # Running it again replaces, never doubles.
            await lh.write_season(conn, 1, TEST_SEASON, "espn", picks, moves, {})
            assert await conn.fetchval("SELECT count(*) FROM history_moves WHERE season = $1", TEST_SEASON) == 1
            assert await conn.fetchval("SELECT count(*) FROM history_draft_picks WHERE season = $1", TEST_SEASON) == 1
        finally:
            await conn.execute("DELETE FROM history_moves WHERE season = $1", TEST_SEASON)
            await conn.execute("DELETE FROM history_draft_picks WHERE season = $1", TEST_SEASON)
            await conn.execute("DELETE FROM teams_by_season WHERE id = $1", team)
            await conn.execute("DELETE FROM players WHERE sleeper_player_id = 'test_hist_p1'")
            await conn.execute("DELETE FROM owners WHERE owner_id = $1", owner)
