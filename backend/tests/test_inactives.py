"""Game-day inactives (app/notifications/inactives.py)."""
from datetime import datetime, timedelta, timezone

from app.notifications import inactives

NOW = datetime(2026, 10, 11, 15, 30, tzinfo=timezone.utc)


def _game(gid, minutes_to_kickoff, state="pre"):
    return {"id": gid, "state": state, "date": (NOW + timedelta(minutes=minutes_to_kickoff)).isoformat(), "home_team": "BUF", "away_team": "NE"}


def test_window_is_88_minutes_before_kickoff_until_kickoff():
    inactives._reset_for_tests()
    games = [_game("a", 85), _game("b", 95), _game("c", -5, "in"), _game("d", 30), _game("e", 30, "post")]
    assert [g["id"] for g in inactives.games_in_window(games, NOW)] == ["a", "d"]


def test_window_labels():
    assert inactives.window_label(datetime(2026, 11, 29, 18, 0, tzinfo=timezone.utc)) == "Early-game"
    assert inactives.window_label(datetime(2026, 11, 29, 21, 25, tzinfo=timezone.utc)) == "Late-game"
    assert inactives.window_label(datetime(2026, 11, 30, 1, 20, tzinfo=timezone.utc)) == "Sunday night"
    assert inactives.window_label(datetime(2026, 11, 29, 14, 30, tzinfo=timezone.utc)) == "Morning-game"
    # 4:05 and 4:25 are one window.
    assert inactives.window_key(datetime(2026, 11, 29, 21, 5, tzinfo=timezone.utc)) == inactives.window_key(
        datetime(2026, 11, 29, 21, 25, tzinfo=timezone.utc)
    )


class FakeConn:
    def __init__(self, rows, existing_keys=()):
        self.rows = rows
        self.keys = set(existing_keys)

    async def fetch(self, sql, *args):
        return self.rows

    async def fetchval(self, sql, *args):
        return 1 if args and args[0] in self.keys else None

    async def fetchrow(self, sql, *args):
        if args[0] in self.keys:
            return None
        self.keys.add(args[0])
        return {"key": args[0]}


async def test_only_starters_once_and_not_after_a_listed_out_alert(monkeypatch):
    sent = []

    async def fake_send(conn, owner_id, payload):
        sent.append((owner_id, payload))

    async def prefs(conn, owner_id):
        return {"push_enabled": True, "notify_injuries": True}

    monkeypatch.setattr(inactives.dispatcher, "send_to_owner", fake_send)
    monkeypatch.setattr(inactives.preferences_queries, "get_preferences", prefs)
    rows = [
        {"team_id": 1, "lineup_slot": "WR", "owner_id": 11, "league_id": 1, "full_name": "Puka Nacua", "sleeper_player_id": "p1", "injury_status": "Questionable"},
        {"team_id": 2, "lineup_slot": "BE", "owner_id": 22, "league_id": 1, "full_name": "Puka Nacua", "sleeper_player_id": "p1", "injury_status": "Questionable"},
        {"team_id": 3, "lineup_slot": "RB", "owner_id": 33, "league_id": 1, "full_name": "Already Out", "sleeper_player_id": "p2", "injury_status": "Out"},
        {"team_id": 4, "lineup_slot": "RB", "owner_id": 44, "league_id": 1, "full_name": "Breece Hall", "sleeper_player_id": "p3", "injury_status": None},
    ]
    conn = FakeConn(rows, existing_keys={"pregame-1-2026-6-3-p2"})
    await inactives.notify_inactive_starters(conn, 2026, 6, [101, 102], "1:00 PM ET")
    await inactives.notify_inactive_starters(conn, 2026, 6, [101, 102], "1:00 PM ET")
    assert [(o, p["title"]) for o, p in sent] == [(11, "🚫 Puka Nacua is INACTIVE")]


class FakeResponse:
    def __init__(self, body):
        self.body = body

    def json(self):
        return self.body


class FakeClient:
    def __init__(self, rosters):
        self.rosters = rosters

    async def get(self, url):
        if url.endswith("/competitors"):
            return FakeResponse({"items": [{"$ref": f"https://x/competitors/{team}?lang=en"} for team in self.rosters]})
        team = url.split("/")[-2]
        return FakeResponse({"entries": [{"playerId": pid, "didNotPlay": True} for pid in self.rosters[team]]})


async def test_a_real_list_of_a_dozen_counts_but_a_roster_dump_does_not():
    # NO @ CIN, 2026-11-29: 11 and 12 inactives, Tee Higgins among them.
    client = FakeClient({"4": list(range(1, 12)), "18": list(range(100, 112)), "20": list(range(200, 250))})
    ids, full_teams = await inactives.fetch_inactive_espn_ids(client, "401873087")
    assert ids == list(range(1, 12)) + list(range(100, 112))
    assert full_teams == 2


class DigestConn(FakeConn):
    def __init__(self, players, owners):
        super().__init__([])
        self.players, self.owners = players, owners

    async def fetch(self, sql, *args):
        return self.players if "FROM players" in sql else self.owners


async def test_roundup_goes_to_everyone_once_and_marks_your_starters(monkeypatch):
    sent = []

    async def fake_send(conn, owner_id, payload):
        sent.append((owner_id, payload))
        return 1

    async def prefs(conn, owner_id):
        return {"push_enabled": owner_id != 33, "notify_injuries": True}

    monkeypatch.setattr(inactives.dispatcher, "send_to_owner", fake_send)
    monkeypatch.setattr(inactives.preferences_queries, "get_preferences", prefs)
    players = [{"sleeper_player_id": "p1", "full_name": "Tee Higgins", "position": "WR", "pro_team": "CIN"}]
    owners = [
        {"owner_id": 11, "league_ids": [1], "starting": ["p1"]},
        {"owner_id": 22, "league_ids": [1, 2], "starting": []},
        {"owner_id": 33, "league_ids": [1], "starting": []},
    ]
    conn = DigestConn(players, owners)
    kickoff = datetime(2026, 11, 29, 18, 0, tzinfo=timezone.utc)
    await inactives.send_digest(conn, 2026, 12, "2026-11-29T18", "Early-game", [4239993], kickoff)
    await inactives.send_digest(conn, 2026, 12, "2026-11-29T18", "Early-game", [4239993], kickoff)
    assert [o for o, _ in sent] == [11, 22]
    assert sent[0][1]["title"] == "🏈 Early-game inactives"
    assert sent[0][1]["body"] == "• Tee Higgins (CIN WR) · your starter"
    assert sent[1][1]["body"] == "• Tee Higgins (CIN WR)"
    # Chatter for "My team" unless it's your starter; quiet only if every league is muted.
    assert sent[1][1]["data"]["league_wide"] is True and sent[1][1]["data"]["league_ids"] == [1, 2]
    assert "league_wide" not in sent[0][1]["data"]


async def test_roundup_waits_for_every_game_in_the_window_or_the_hour_mark(monkeypatch):
    inactives._reset_for_tests()
    calls = []

    async def fake_digest(conn, season, week, key, label, ids, kickoff):
        calls.append((key, ids))
        return 1

    class Pool:
        def acquire(self):
            class Ctx:
                async def __aenter__(self):
                    return None

                async def __aexit__(self, *a):
                    return False

            return Ctx()

    monkeypatch.setattr(inactives, "send_digest", fake_digest)
    games = [_game("a", 80), _game("b", 80)]
    inactives._lists["a"] = ([1, 2, 3], 2)
    await inactives._digests(Pool(), 2026, 6, games, NOW)
    assert calls == []
    inactives._lists["b"] = ([4], 1)
    await inactives._digests(Pool(), 2026, 6, games, NOW)
    assert calls == []
    await inactives._digests(Pool(), 2026, 6, games, NOW + timedelta(minutes=21))
    assert calls == [(inactives.window_key(NOW + timedelta(minutes=80)), [1, 2, 3, 4])]


class FantasyClient:
    def __init__(self, statuses, fail=False):
        self.statuses, self.fail = statuses, fail

    async def get(self, url, params=None, headers=None):
        if self.fail:
            raise RuntimeError("ESPN down")

        class R(FakeResponse):
            def raise_for_status(self):
                pass

        return R({"players": [{"player": {"id": i, "injuryStatus": s}} for i, s in self.statuses.items()]})


async def test_espn_has_him_active_so_he_isnt_inactive():
    # PIT @ JAX, 2026-12-14: Tuten (4882093) was in ESPN's didNotPlay but
    # ESPN fantasy had him ACTIVE, and he played. Washington really sat.
    client = FantasyClient({4882093: "ACTIVE", 4432620: "QUESTIONABLE", 1: "OUT"})
    assert await inactives.confirmed_inactive(client, 2026, [4882093, 4432620, 1]) == [4432620, 1]


async def test_no_fantasy_feed_means_nobody_is_called_inactive():
    import pytest

    with pytest.raises(RuntimeError):
        await inactives.confirmed_inactive(FantasyClient({}, fail=True), 2026, [1])
