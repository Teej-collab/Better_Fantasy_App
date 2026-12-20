from app.config import DEFAULT_LEAGUE_ID
from app.domain import playoffs
from app.domain.playoff_exceptions import (
    PlayoffAlreadyGeneratedError,
    PlayoffTeamCountUnknownError,
    RegularSeasonNotStartedError,
    UnsupportedPlayoffTeamCountError,
)
from tests.conftest import TEST_SEASON


async def _seed_team(pool, suffix, espn_team_id):
    async with pool.acquire() as conn:
        owner_id = await conn.fetchval(
            "INSERT INTO owners (espn_member_id, display_name) VALUES ($1, $2) RETURNING owner_id",
            f"test-playoffs-owner-{suffix}", f"Owner {suffix}",
        )
        team_id = await conn.fetchval(
            "INSERT INTO teams_by_season (season, espn_team_id, owner_id, team_name) VALUES ($1, $2, $3, $4) RETURNING id",
            TEST_SEASON, espn_team_id, owner_id, f"Team {suffix}",
        )
    return team_id


async def _seed_regular_season_matchup(pool, week, home_team_id, away_team_id, home_score, away_score):
    async with pool.acquire() as conn:
        await conn.execute(
            "INSERT INTO matchups (season, week, home_team_id, away_team_id, home_score, away_score) "
            "VALUES ($1, $2, $3, $4, $5, $6)",
            TEST_SEASON, week, home_team_id, away_team_id, home_score, away_score,
        )


async def _set_playoff_settings(pool, playoff_team_count, weeks_per_matchup=1, start_week=None):
    async with pool.acquire() as conn:
        await conn.execute(
            "INSERT INTO league_playoff_settings (season, league_id, playoff_team_count, weeks_per_matchup, start_week) "
            "VALUES ($1, $2, $3, $4, $5)",
            TEST_SEASON, DEFAULT_LEAGUE_ID, playoff_team_count, weeks_per_matchup, start_week,
        )


async def _four_team_bracket_fixture(pool):
    """4 teams with a clean, deterministic regular-season ranking:
    team_1 (2-0, best), team_2 (1-1 but more points), team_3 (1-1,
    fewer points), team_4 (0-2, worst) — seeds 1-4 in that order."""
    team_1 = await _seed_team(pool, "one", 301)
    team_2 = await _seed_team(pool, "two", 302)
    team_3 = await _seed_team(pool, "three", 303)
    team_4 = await _seed_team(pool, "four", 304)
    await _seed_regular_season_matchup(pool, 1, team_1, team_4, 120, 80)
    await _seed_regular_season_matchup(pool, 1, team_2, team_3, 110, 90)
    await _seed_regular_season_matchup(pool, 2, team_1, team_3, 115, 95)
    await _seed_regular_season_matchup(pool, 2, team_4, team_2, 85, 105)
    return team_1, team_2, team_3, team_4


async def test_generate_playoff_bracket_seeds_round_1_from_standings(pool):
    team_1, team_2, team_3, team_4 = await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4, weeks_per_matchup=2)

    async with pool.acquire() as conn:
        nodes = await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)

    round_1 = sorted((n for n in nodes if n["round"] == 1), key=lambda n: n["slot"])
    assert len(round_1) == 2
    assert round_1[0]["team_a_id"] == team_1 and round_1[0]["team_a_seed"] == 1
    assert round_1[0]["team_b_id"] == team_4 and round_1[0]["team_b_seed"] == 4
    assert round_1[1]["team_a_id"] == team_2 and round_1[1]["team_a_seed"] == 2
    assert round_1[1]["team_b_id"] == team_3 and round_1[1]["team_b_seed"] == 3

    # Round 2: the championship and the 3rd-place game, both waiting on the semis.
    round_2 = {n["code"]: n for n in nodes if n["round"] == 2}
    assert set(round_2) == {"F", "3RD"}
    assert all(n["team_a_id"] is None and n["team_b_id"] is None for n in round_2.values())


async def test_generate_playoff_bracket_creates_real_matchup_weeks_for_round_1(pool):
    team_1, team_2, team_3, team_4 = await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4, weeks_per_matchup=2)

    async with pool.acquire() as conn:
        await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
        rows = await conn.fetch(
            "SELECT week, home_team_id, away_team_id, is_playoff, playoff_bracket_matchup_id FROM matchups "
            "WHERE season = $1 AND is_playoff = TRUE ORDER BY week, home_team_id",
            TEST_SEASON,
        )

    weeks = sorted({r["week"] for r in rows})
    assert weeks == [3, 4]  # last regular-season week was 2 -> playoffs start at 3
    assert len(rows) == 4  # 2 round-1 pairings x 2 weeks each
    assert all(r["is_playoff"] for r in rows)
    assert all(r["playoff_bracket_matchup_id"] is not None for r in rows)


async def test_generate_playoff_bracket_honors_explicit_start_week(pool):
    await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4, weeks_per_matchup=1, start_week=15)

    async with pool.acquire() as conn:
        await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
        weeks = await conn.fetch(
            "SELECT DISTINCT week FROM matchups WHERE season = $1 AND is_playoff = TRUE", TEST_SEASON
        )
    assert {r["week"] for r in weeks} == {15}


async def test_generate_playoff_bracket_rejects_double_generation(pool):
    await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4)

    async with pool.acquire() as conn:
        await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
        try:
            await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
            assert False, "expected PlayoffAlreadyGeneratedError"
        except PlayoffAlreadyGeneratedError:
            pass


async def test_generate_playoff_bracket_gives_the_top_seed_a_bye(pool):
    # 3 playoff teams: seeds 2 and 3 play a semifinal, seed 1 waits in the
    # final for its winner.
    await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=3)

    async with pool.acquire() as conn:
        nodes = {n["code"]: n for n in await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)}
    assert set(nodes) == {"SF2", "F"}
    assert (nodes["SF2"]["team_a_seed"], nodes["SF2"]["team_b_seed"]) == (2, 3)
    assert nodes["F"]["team_a_seed"] == 1 and nodes["F"]["team_b_id"] is None


async def test_generate_playoff_bracket_rejects_too_many_teams(pool):
    await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=17)

    async with pool.acquire() as conn:
        try:
            await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
            assert False, "expected UnsupportedPlayoffTeamCountError"
        except UnsupportedPlayoffTeamCountError:
            pass


def test_bracket_spec_six_teams_gives_seeds_one_and_two_byes():
    games = {g["code"]: g for g in playoffs.bracket_spec(6, 12)}
    assert [games[c]["sources"] for c in ("R1-2", "R1-4")] == [
        [{"kind": "seed", "seed": 4}, {"kind": "seed", "seed": 5}],
        [{"kind": "seed", "seed": 3}, {"kind": "seed", "seed": 6}],
    ]
    assert games["SF1"]["sources"] == [{"kind": "seed", "seed": 1}, {"kind": "winner", "code": "R1-2"}]
    assert games["SF2"]["sources"] == [{"kind": "seed", "seed": 2}, {"kind": "winner", "code": "R1-4"}]
    assert games["F"]["places"] == [1, 2] and "3RD" in games


def test_bracket_spec_every_size_seeds_each_team_once():
    for n in range(2, 17):
        winners = [g for g in playoffs.bracket_spec(n, 16) if g["bracket"] == "winners"]
        seeds = sorted(src["seed"] for g in winners for src in g["sources"] if src["kind"] == "seed")
        assert seeds == list(range(1, n + 1)), n


async def test_generate_playoff_bracket_rejects_unknown_team_count(pool):
    await _four_team_bracket_fixture(pool)

    async with pool.acquire() as conn:
        try:
            await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
            assert False, "expected PlayoffTeamCountUnknownError"
        except PlayoffTeamCountUnknownError:
            pass


async def test_generate_playoff_bracket_rejects_no_regular_season(pool):
    await _seed_team(pool, "lonely", 399)
    await _set_playoff_settings(pool, playoff_team_count=2)

    async with pool.acquire() as conn:
        try:
            await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
            assert False, "expected RegularSeasonNotStartedError"
        except RegularSeasonNotStartedError:
            pass


async def _score_playoff_week(pool, week, home_team_id, away_team_id, home_score, away_score):
    async with pool.acquire() as conn:
        await conn.execute(
            "UPDATE matchups SET home_score = $1, away_score = $2 "
            "WHERE season = $3 AND week = $4 AND home_team_id = $5 AND away_team_id = $6",
            home_score, away_score, TEST_SEASON, week, home_team_id, away_team_id,
        )


async def _flip_to(pool, week):
    """league_state.current_week = week: every earlier week has flipped
    (resolve_ready_playoff_matchups decides only games whose last week
    has)."""
    async with pool.acquire() as conn:
        await conn.execute(
            "INSERT INTO league_state (season, current_week) VALUES ($1, $2) "
            "ON CONFLICT (season) DO UPDATE SET current_week = EXCLUDED.current_week",
            TEST_SEASON, week,
        )


async def test_resolve_ready_playoff_matchups_waits_for_all_weeks_scored(pool):
    team_1, team_2, team_3, team_4 = await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4, weeks_per_matchup=2)
    async with pool.acquire() as conn:
        await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
    await _flip_to(pool, 99)

    await _score_playoff_week(pool, 3, team_1, team_4, 100, 90)  # only week 3 of 2 scored so far

    async with pool.acquire() as conn:
        resolved = await playoffs.resolve_ready_playoff_matchups(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
    assert resolved == []


async def test_resolve_ready_playoff_matchups_resolves_on_aggregate_score(pool):
    team_1, team_2, team_3, team_4 = await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4, weeks_per_matchup=2)
    async with pool.acquire() as conn:
        await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
    await _flip_to(pool, 99)

    # team_1 (home both weeks) beats team_4 in aggregate: 100+100=200 vs 90+80=170.
    await _score_playoff_week(pool, 3, team_1, team_4, 100, 90)
    await _score_playoff_week(pool, 4, team_1, team_4, 100, 80)

    async with pool.acquire() as conn:
        resolved = await playoffs.resolve_ready_playoff_matchups(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
        winner = await conn.fetchval(
            "SELECT winner_team_id FROM playoff_bracket_matchups WHERE season = $1 AND round = 1 AND slot = 0",
            TEST_SEASON,
        )
    assert len(resolved) == 1
    assert winner == team_1


async def test_resolve_ready_playoff_matchups_tie_goes_to_better_seed(pool):
    team_1, team_2, team_3, team_4 = await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4, weeks_per_matchup=1)
    async with pool.acquire() as conn:
        await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
    await _flip_to(pool, 99)

    await _score_playoff_week(pool, 3, team_1, team_4, 100, 100)  # exact tie

    async with pool.acquire() as conn:
        await playoffs.resolve_ready_playoff_matchups(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
        winner = await conn.fetchval(
            "SELECT winner_team_id FROM playoff_bracket_matchups WHERE season = $1 AND round = 1 AND slot = 0",
            TEST_SEASON,
        )
    assert winner == team_1  # team_a (seed 1, the better seed) wins a tie


async def test_resolve_ready_playoff_matchups_advances_winner_to_next_round(pool):
    team_1, team_2, team_3, team_4 = await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4, weeks_per_matchup=1)
    async with pool.acquire() as conn:
        await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
    await _flip_to(pool, 99)

    # Semifinal 1 (slot 0): team_1 beats team_4.
    await _score_playoff_week(pool, 3, team_1, team_4, 100, 90)
    async with pool.acquire() as conn:
        await playoffs.resolve_ready_playoff_matchups(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
        final_after_one_semi = await conn.fetchrow(
            "SELECT team_a_id, team_b_id FROM playoff_bracket_matchups WHERE season = $1 AND code = 'F'",
            TEST_SEASON,
        )
    assert final_after_one_semi["team_a_id"] == team_1
    assert final_after_one_semi["team_b_id"] is None  # other semifinal not resolved yet

    # No round-2 matchup weeks yet — only one feeder is known.
    async with pool.acquire() as conn:
        round_2_weeks = await conn.fetchval(
            "SELECT count(*) FROM matchups m JOIN playoff_bracket_matchups b ON m.playoff_bracket_matchup_id = b.id "
            "WHERE b.season = $1 AND b.code = 'F'",
            TEST_SEASON,
        )
    assert round_2_weeks == 0

    # Semifinal 2 (slot 1): team_2 beats team_3.
    await _score_playoff_week(pool, 3, team_2, team_3, 95, 85)
    async with pool.acquire() as conn:
        resolved = await playoffs.resolve_ready_playoff_matchups(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
        final_after_both = await conn.fetchrow(
            "SELECT team_a_id, team_b_id FROM playoff_bracket_matchups WHERE season = $1 AND code = 'F'",
            TEST_SEASON,
        )
        final_week_row = await conn.fetchrow(
            "SELECT week, home_team_id, away_team_id FROM matchups m "
            "JOIN playoff_bracket_matchups b ON m.playoff_bracket_matchup_id = b.id "
            "WHERE b.season = $1 AND b.code = 'F'",
            TEST_SEASON,
        )
    assert len(resolved) == 1  # only semifinal 2 resolved this call
    assert final_after_both["team_a_id"] == team_1
    assert final_after_both["team_b_id"] == team_2
    assert final_week_row["week"] == 4  # round 2 starts right after round 1's single week
    assert {final_week_row["home_team_id"], final_week_row["away_team_id"]} == {team_1, team_2}


async def test_resolve_waits_for_the_last_week_to_flip(pool):
    """2026-12-17: live scoring writes a week's scores from its first
    kickoff, so week 2 of a two-week semifinal had scores Thursday night
    and the game was decided on week 1 alone. Scored isn't over: the
    game waits until its last week has flipped."""
    team_1, team_2, team_3, team_4 = await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4, weeks_per_matchup=2)
    async with pool.acquire() as conn:
        await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
    # Week 3 is done; week 4 (the game's last) is live with early points.
    await _score_playoff_week(pool, 3, team_1, team_4, 120, 90)
    await _score_playoff_week(pool, 4, team_1, team_4, 10, 35)
    await _flip_to(pool, 4)
    async with pool.acquire() as conn:
        assert await playoffs.resolve_ready_playoff_matchups(conn, TEST_SEASON, DEFAULT_LEAGUE_ID) == []
        final = await conn.fetchrow(
            "SELECT team_a_id, team_b_id FROM playoff_bracket_matchups WHERE season = $1 AND code = 'F'", TEST_SEASON
        )
    assert (final["team_a_id"], final["team_b_id"]) == (None, None)

    # Week 4 finishes (team_4 comes back, 190 to 180) and flips.
    await _score_playoff_week(pool, 4, team_1, team_4, 60, 100)
    await _flip_to(pool, 5)
    async with pool.acquire() as conn:
        resolved = await playoffs.resolve_ready_playoff_matchups(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
    assert [r["winner_team_id"] for r in resolved if r["code"] == "SF1"] == [team_4]


async def test_resolve_ready_playoff_matchups_is_idempotent(pool):
    team_1, team_2, team_3, team_4 = await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4, weeks_per_matchup=1)
    async with pool.acquire() as conn:
        await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
    await _flip_to(pool, 99)

    await _score_playoff_week(pool, 3, team_1, team_4, 100, 90)
    async with pool.acquire() as conn:
        first = await playoffs.resolve_ready_playoff_matchups(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
        second = await playoffs.resolve_ready_playoff_matchups(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
    assert len(first) == 1
    assert second == []


async def test_projected_playoff_picture_seeds_from_current_standings(pool):
    team_1, team_2, team_3, team_4 = await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4)

    async with pool.acquire() as conn:
        projected = await playoffs.get_projected_playoff_picture(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)

    assert len(projected) == 2
    matchup_by_slot = {m["slot"]: m for m in projected}
    assert matchup_by_slot[0]["team_a_id"] == team_1 and matchup_by_slot[0]["team_a_seed"] == 1
    assert matchup_by_slot[0]["team_b_id"] == team_4 and matchup_by_slot[0]["team_b_seed"] == 4
    assert matchup_by_slot[1]["team_a_id"] == team_2 and matchup_by_slot[1]["team_a_seed"] == 2
    assert matchup_by_slot[1]["team_b_id"] == team_3 and matchup_by_slot[1]["team_b_seed"] == 3


async def test_projected_playoff_picture_none_without_playoff_settings(pool):
    await _four_team_bracket_fixture(pool)

    async with pool.acquire() as conn:
        projected = await playoffs.get_projected_playoff_picture(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
    assert projected is None


async def test_projected_playoff_picture_none_once_a_real_bracket_exists(pool):
    await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4)

    async with pool.acquire() as conn:
        await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
        projected = await playoffs.get_projected_playoff_picture(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
    assert projected is None


def test_bracket_spec_for_this_leagues_shape():
    spec = {g["code"]: g for g in playoffs.bracket_spec(4, 12)}
    assert list(spec) == ["SF1", "SF2", "F", "3RD", "C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8"]
    assert spec["SF1"]["sources"] == [{"kind": "seed", "seed": 1}, {"kind": "seed", "seed": 4}]
    assert spec["3RD"]["sources"] == [{"kind": "loser", "code": "SF1"}, {"kind": "loser", "code": "SF2"}]
    # ESPN's ladder: adjacent seeds, then losers cross over.
    assert spec["C1"]["sources"] == [{"kind": "seed", "seed": 5}, {"kind": "seed", "seed": 6}]
    assert spec["C6"]["sources"] == [{"kind": "loser", "code": "C1"}, {"kind": "winner", "code": "C3"}]
    assert spec["C8"]["label"] == "Toilet Bowl"
    assert spec["C8"]["places"] == [11, 12]
    # A 4-team league has no consolation games.
    assert [g["code"] for g in playoffs.bracket_spec(4, 4)] == ["SF1", "SF2", "F", "3RD"]


async def _twelve_team_fixture(pool):
    """12 teams, one regular-season week, scores 200 down to 90 by team
    number so the seeds are team 1..12 in order (all 1-0 or 0-1; points
    break the tie)."""
    teams = [await _seed_team(pool, f"twelve-{n}", 400 + n) for n in range(1, 13)]
    for i in range(6):
        hi, lo = teams[i], teams[11 - i]
        await _seed_regular_season_matchup(pool, 1, hi, lo, 200 - 10 * i, 90 + 10 * i)
    return teams


async def test_generate_playoff_bracket_builds_the_consolation_ladder(pool):
    teams = await _twelve_team_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4, weeks_per_matchup=2)
    async with pool.acquire() as conn:
        nodes = await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
        round_1_weeks = await conn.fetch(
            "SELECT b.code, m.week FROM matchups m JOIN playoff_bracket_matchups b ON b.id = m.playoff_bracket_matchup_id "
            "WHERE b.season = $1 ORDER BY b.code, m.week",
            TEST_SEASON,
        )
    by_code = {n["code"]: n for n in nodes}
    assert len(nodes) == 12
    assert by_code["C1"]["bracket"] == "consolation"
    seeds = await _seeds(pool)
    assert (by_code["C1"]["team_a_id"], by_code["C1"]["team_b_id"]) == (seeds[5], seeds[6])
    assert (by_code["C4"]["team_a_id"], by_code["C4"]["team_b_id"]) == (seeds[11], seeds[12])
    assert by_code["C8"]["team_a_id"] is None
    # Every round-1 game (2 semis + 4 ladder games) gets both weeks.
    assert {(r["code"], r["week"]) for r in round_1_weeks} == {
        (c, w) for c in ("SF1", "SF2", "C1", "C2", "C3", "C4") for w in (2, 3)
    }


async def _seeds(pool) -> dict[int, int]:
    async with pool.acquire() as conn:
        standings = await playoffs.get_standings(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
    return {i + 1: r["team_id"] for i, r in enumerate(standings)}


async def test_ladder_sends_losers_to_the_toilet_bowl(pool):
    await _twelve_team_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4, weeks_per_matchup=1)
    seeds = await _seeds(pool)
    async with pool.acquire() as conn:
        await playoffs.generate_playoff_bracket(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
    await _flip_to(pool, 99)
    # GmC3: 9 beats 10. GmC4: 12 upsets 11.
    await _score_playoff_week(pool, 2, seeds[9], seeds[10], 120, 100)
    await _score_playoff_week(pool, 2, seeds[11], seeds[12], 90, 110)
    async with pool.acquire() as conn:
        await playoffs.resolve_ready_playoff_matchups(conn, TEST_SEASON, DEFAULT_LEAGUE_ID)
        bowl = await conn.fetchrow(
            "SELECT id, team_a_id, team_b_id FROM playoff_bracket_matchups WHERE season = $1 AND code = 'C8'", TEST_SEASON
        )
        bowl_weeks = await conn.fetchval("SELECT COUNT(*) FROM matchups WHERE playoff_bracket_matchup_id = $1", bowl["id"])
        c7 = await conn.fetchrow(
            "SELECT team_a_id, team_b_id FROM playoff_bracket_matchups WHERE season = $1 AND code = 'C7'", TEST_SEASON
        )
    # The two losers meet in the Toilet Bowl, and its week is scheduled.
    assert (bowl["team_a_id"], bowl["team_b_id"]) == (seeds[10], seeds[11])
    assert bowl_weeks == 1
    # GmC4's winner waits in GmC7 for GmC2's loser.
    assert (c7["team_a_id"], c7["team_b_id"]) == (None, seeds[12])


def test_bracket_spec_bye_league_gets_consolation_and_toilet_bowl():
    # 6 of 12: 8v9 then 7 for 7th; 11v12, the loser meets 10, and the
    # Toilet Bowl's loser is last.
    games = {g["code"]: g for g in playoffs.bracket_spec(6, 12)}
    assert games["C1"]["sources"] == [{"kind": "seed", "seed": 8}, {"kind": "seed", "seed": 9}]
    assert games["C2"]["sources"] == [{"kind": "seed", "seed": 7}, {"kind": "winner", "code": "C1"}]
    assert games["C2"]["places"] == [7, 8]
    assert games["T1"]["sources"] == [{"kind": "seed", "seed": 11}, {"kind": "seed", "seed": 12}]
    assert games["T2"]["sources"] == [{"kind": "seed", "seed": 10}, {"kind": "loser", "code": "T1"}]
    assert games["T2"]["places"] == [11, 12] and games["T2"]["toilet_bowl"]
    # Both end the week of the final.
    assert games["C2"]["round"] == games["T2"]["round"] == games["F"]["round"]



async def test_generate_bracket_if_due_waits_for_the_last_regular_season_week(pool):
    await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4)

    async with pool.acquire() as conn:
        assert await playoffs.generate_bracket_if_due(conn, TEST_SEASON, 1, DEFAULT_LEAGUE_ID) is None
        assert await conn.fetchval("SELECT COUNT(*) FROM playoff_bracket_matchups WHERE season = $1", TEST_SEASON) == 0


async def test_generate_bracket_if_due_seeds_once_and_replaces_provider_leftovers(pool):
    # 2026-12-09: ESPN's shadow pairings (1 vs 2 here) sat in week 3
    # because nobody ran the manual trigger.
    team_1, team_2, team_3, team_4 = await _four_team_bracket_fixture(pool)
    await _set_playoff_settings(pool, playoff_team_count=4)
    async with pool.acquire() as conn:
        await conn.execute(
            "INSERT INTO matchups (season, week, home_team_id, away_team_id, home_score, away_score, is_playoff) "
            "VALUES ($1, 3, $2, $3, 0, 0, TRUE)",
            TEST_SEASON, team_1, team_2,
        )
        nodes = await playoffs.generate_bracket_if_due(conn, TEST_SEASON, 2, DEFAULT_LEAGUE_ID)
        assert nodes
        week_3 = await conn.fetch(
            "SELECT home_team_id, away_team_id, playoff_bracket_matchup_id FROM matchups WHERE season = $1 AND week = 3 ORDER BY id",
            TEST_SEASON,
        )
        assert [(r["home_team_id"], r["away_team_id"]) for r in week_3] == [(team_1, team_4), (team_2, team_3)]
        assert all(r["playoff_bracket_matchup_id"] for r in week_3)
        # Already seeded: later flips leave it alone.
        assert await playoffs.generate_bracket_if_due(conn, TEST_SEASON, 3, DEFAULT_LEAGUE_ID) is None


async def test_generate_bracket_if_due_skips_a_league_without_a_playoff_size(pool):
    await _four_team_bracket_fixture(pool)
    async with pool.acquire() as conn:
        assert await playoffs.generate_bracket_if_due(conn, TEST_SEASON, 2, DEFAULT_LEAGUE_ID) is None
