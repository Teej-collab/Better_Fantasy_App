"""Live win chances for playoff games (app/domain/playoff_live.py): a
two-week game counts the first week's points."""
from app.domain import playoff_live


def _world(weeks):
    return {
        "status": "live",
        "games": [{"code": "SF1", "weeks": weeks, "team_a_id": 1, "team_b_id": 2, "winner_team_id": None}],
        "schedule": [
            {"played": True, "home_team_id": 1, "away_team_id": 2, "home_score": 120.0, "away_score": 120.0},
        ],
    }


class Conn:
    def __init__(self, prior):
        self.prior = prior

    async def fetchval(self, *args):
        return 15

    async def fetch(self, *args):
        return self.prior


async def _chance(monkeypatch, weeks, prior, a=(60.0, 120.0), b=(60.0, 120.0)):
    async def world(conn, season, league_id):
        return _world(weeks)

    async def context(conn, season, week, league_id):
        return {"matchups": [{"home": {"team_id": 1, "score": a[0], "projected_total": a[1]}, "away": {"team_id": 2, "score": b[0], "projected_total": b[1]}}]}

    async def stdev(conn, season, league_id):
        return 25.0

    monkeypatch.setattr(playoff_live, "get_playoff_world", world)
    monkeypatch.setattr(playoff_live, "build_week_matchup_context", context)
    monkeypatch.setattr(playoff_live.league_queries, "get_team_score_stdev", stdev)
    return (await playoff_live.get_live_chances(Conn(prior), 2026, 1))["games"]["SF1"]


async def test_an_even_one_week_game_is_a_coin_flip(monkeypatch):
    assert await _chance(monkeypatch, [15], []) == 50.0


async def test_the_first_weeks_lead_counts_in_week_two(monkeypatch):
    lead = [{"week": 14, "home_team_id": 1, "home_score": 140.0, "away_score": 100.0}]
    assert await _chance(monkeypatch, [14, 15], lead) > 85


async def test_more_game_left_means_less_certainty(monkeypatch):
    # Same 10-point projected edge: in week one of two it's less sure.
    one_week = await _chance(monkeypatch, [15], [], a=(60.0, 130.0))
    first_of_two = await _chance(monkeypatch, [15, 16], [], a=(60.0, 130.0))
    assert one_week > first_of_two > 50


async def test_never_certain_while_undecided(monkeypatch):
    assert await _chance(monkeypatch, [15], [], a=(200.0, 200.0), b=(10.0, 10.0)) == 99.9
