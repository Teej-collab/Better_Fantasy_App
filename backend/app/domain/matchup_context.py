"""
Everything a matchup view needs — the week-list expand-card (every
matchup in a week, batched to avoid a fetch storm) and the full
matchup detail page (one matchup, fetched directly) both render from
the same per-matchup shape, built by `_matchup_entry` below: each
team's record (existing standings query), hot/cold streak (batched —
see app/domain/streaks.py), real all-time head-to-head (any owner
pair, not just curated rivalries — see queries/league.py's
get_head_to_head), whether the matchup is a curated rivalry, whether
it's the week's Game of the Week (existing find_game_of_the_week,
unchanged), a win-probability estimate (live once the matchup has
started, projection-only before kickoff — app/domain/win_probability.py), each
side's roster (with boom/bust flags) plus starters' combined projected
total, and — scoped to just these two teams, not the week's overall
winner — bench crime and clutch/choke status.

Ported from the shape of Fantasy_Helper's bot/discord_bot/embeds/
preview_embed.py (build_preview_embed / build_matchup_detail_embed),
which already assembled exactly this same set of facts per matchup for
the Discord /preview command — just returning structured data here
instead of building a Discord embed, and computing head-to-head live
for every matchup instead of only the ones with a curated rivalry
entry.

`narrative` is filled in by app/domain/narrative_engine.py — real
generated text once ANTHROPIC_API_KEY is configured and the matchup is
in an eligible state, null otherwise (no key set, or nothing eligible
yet — see that module for exactly when "preview" vs "recap" applies).
build_week_matchup_context only ever reads the cache (never triggers a
live generation — see narrative_engine.get_cached_narrative's own
docstring for why); build_matchup_detail is the one path allowed to
actually generate.
"""
import asyncio
import json

from app.config import DEFAULT_LEAGUE_ID
from app.db import get_pool, on_own_conn
from app.domain import narrative_engine
from app.domain.live_injuries import get_injury_states
from app.domain.live_projection import game_clock_by_pro_team, live_projection, live_team_total, remaining_share
from app.domain.playoff_game import frame as playoff_frame, game_for_matchup, regular_season_ppg
from app.domain.nfl_schedule import (
    game_status_by_pro_team,
    live_status_by_pro_team,
    locked_pro_teams,
    schedule_lookup_by_pro_team,
)
from app.domain.streaks import get_result_streaks, get_team_streaks
from app.domain.team_profile import find_game_of_the_week
from app.domain.weekly_awards import get_clutch_choke_status_by_team
from app.domain.win_probability import estimate_win_probability
from app.providers.nfl_scoreboard import get_week_scoreboard, is_week_final
from app.queries import league as queries
from app.queries import narrative as narrative_queries
from app.queries import team_position_rankings as position_rankings_queries
from app.queries.power_rankings import get_latest_power_rank_by_team

# Defense-vs-position matchup rank only applies to these positions — see
# migration 465f0b1ffe3f for why D/ST is deliberately excluded.
_POSITION_RANK_ELIGIBLE = {"QB", "RB", "WR", "TE", "K"}

_STARTER_EXCLUDED_SLOTS = {"BE", "IR", "TAXI"}


def _projected_total(roster_rows) -> float | None:
    starters = [r for r in roster_rows if r["lineup_slot"] not in _STARTER_EXCLUDED_SLOTS]
    if not starters:
        return None
    return round(sum(float(r["points_projected"] or 0) for r in starters), 2)


# Win probability runs off live projections (app/domain/
# live_projection.py): each starter's points so far plus a pace- and
# injury-aware projection for the rest of their game. That replaced a
# per-player max(points, projection) stopgap (2026-09-10) that never let
# a slow game — or, before 2026-09-24, even a finished dud — lower a
# team's odds.


def _roster_list(
    roster_rows, schedule_by_pro_team, live_status_by_pro_team_map, rankings=None, game_status_by_pro_team_map=None,
    game_clock=None, injuries=None,
):
    rankings = rankings or {}
    game_status_by_pro_team_map = game_status_by_pro_team_map or {}
    game_clock = game_clock or {}
    injuries = injuries or {}
    result = []
    for r in roster_rows:
        info = schedule_by_pro_team.get(r["pro_team"], {})
        live_info = live_status_by_pro_team_map.get(r["pro_team"], {})
        opponent_pro_team = info.get("opponent_pro_team")
        injury = injuries.get(r["player_id"])
        opponent_position_rank = None
        if opponent_pro_team and r["position"] in _POSITION_RANK_ELIGIBLE:
            opponent_position_rank = rankings.get((opponent_pro_team, r["position"]))
        result.append(
            {
                "player_name": r["player_name"],
                "position": r["position"],
                "lineup_slot": r["lineup_slot"],
                "points_scored": float(r["points_scored"]) if r["points_scored"] is not None else None,
                # Pregame projection — never changes during the game.
                "points_projected": float(r["points_projected"]) if r["points_projected"] is not None else None,
                # Its NFL team is off this week (team_bye_weeks).
                "on_bye": bool(r.get("on_bye")),
                # Moves with the game: points so far + pace- and
                # injury-aware rest-of-game projection. Equals the
                # pregame number before kickoff and the real points once
                # the game is final (app/domain/live_projection.py).
                "live_projected": live_projection(
                    r["points_projected"], r["points_scored"], r["position"],
                    game_clock.get(r["pro_team"]), injury["state"] if injury else None,
                ),
                # {"state": "left"|"returned"|"questionable_return"|
                # "doubtful_return"|"ruled_out", "detail"} or null.
                "in_game_injury": injury,
                # Raw per-category stat counts (rec/rec_yd/pass_td/...,
                # see app/domain/scoring_engine.py) behind this week's
                # points_scored — asyncpg returns jsonb as text (no
                # codec registered), so this decodes it into a real
                # object rather than a JSON-string-inside-JSON.
                "raw_stats": json.loads(r["raw_stats"]) if r.get("raw_stats") else None,
                "player_id": r["player_id"],
                "pro_team": r["pro_team"],
                "injury_status": r["injury_status"],
                # Both null pre-season (no cached current week yet) or
                # if a real scoreboard fetch fails — see the two
                # build_* callers below, same "never break the page over
                # this" discipline app/routers/me.py's GET /team uses.
                "next_opponent": info.get("next_opponent"),
                "game_time": info.get("game_time"),
                "opponent_position_rank": opponent_position_rank,
                "is_boom": bool(r["is_boom"]),
                "is_bust": bool(r["is_bust"]),
                # Same live-status cross-reference My Team's GET /team
                # already applies (app/domain/nfl_schedule.py's
                # live_status_by_pro_team) — only ever true during a
                # real in-progress game for this player's own pro_team,
                # for either roster (home or away), not just "my team."
                "on_offense": live_info.get("on_offense", False),
                "is_redzone": live_info.get("is_redzone", False),
                # "scheduled" | "in_progress" | "final" | null (no real
                # scoreboard data this week) — the matchup screen's own
                # grey/white/grey-with-white-score text treatment reads
                # off this directly (see game_status_by_pro_team's own
                # docstring).
                "game_status": game_status_by_pro_team_map.get(r["pro_team"]),
            }
        )
    return result


def _side_dict(
    team_row, score, standings_row, streak, roster_rows, bench_crimes, clutch_choke, win_probability,
    schedule_by_pro_team, touchdowns, live_status_by_pro_team_map, rankings=None, power_rank=None,
    game_status_by_pro_team_map=None, game_clock=None, injuries=None,
):
    return {
        "team_id": team_row["team_id"],
        "team_name": team_row["team_name"],
        "owner_id": team_row["owner_id"],
        "owner_name": team_row["owner_name"],
        "logo_url": team_row["logo_url"],
        # This team's own current power rank (app/domain/
        # weekly_team_stats.py's compute_power_ranks_for_week) — the
        # same Standings-style #N badge, now everywhere a team name
        # shows. Null until that team has at least one ranked week.
        "power_rank": power_rank,
        "score": float(score) if score is not None else None,
        # Real season-to-date total (standings' own points_for) — the
        # "season total" beneath the live score, distinct from
        # projected_total (this week's starters-only projection).
        "season_points": float(standings_row["points_for"]) if standings_row else None,
        "record": (
            f"{standings_row['wins']}-{standings_row['losses']}"
            + (f"-{standings_row['ties']}" if standings_row["ties"] else "")
            if standings_row
            else None
        ),
        "streak": streak,
        # Live team projection (sum of starters' live_projected) — the
        # number that moves during games; pregame_projected_total is the
        # fixed pregame sum.
        "projected_total": live_team_total(roster_rows, game_clock or {}, _injury_state_map(injuries)),
        "pregame_projected_total": _projected_total(roster_rows),
        # How much of this team's week is still to play, 0..1 — the
        # whole-game playoff chance (app/domain/playoff_game.py) needs it.
        "remaining_share": remaining_share(roster_rows, game_clock or {}, _injury_state_map(injuries)),
        "roster": _roster_list(
            roster_rows, schedule_by_pro_team, live_status_by_pro_team_map, rankings, game_status_by_pro_team_map,
            game_clock, injuries,
        ),
        # Real touchdowns scored by this team's active starters this
        # week (see queries.get_touchdowns_for_teams) — empty before
        # any games have been played, same honest-zero as everything
        # else on this page pre-kickoff.
        "touchdowns": touchdowns,
        # Worst crime first (bench_crimes rows already come back ordered
        # by points_diff DESC) — a team can have zero, one, or several;
        # the badge only ever shows the headline one.
        "bench_crime": bench_crimes[0] if bench_crimes else None,
        "clutch_choke": clutch_choke,
        "win_probability": win_probability,
    }


async def _attach_playoff_game(conn, entry, score_stdev) -> None:
    """A playoff game can span weeks (app/domain/playoff_game.py): adds
    the whole game — round name, which week of it this is, each side's
    running and projected game totals — and makes each side's
    win_probability its chance to advance (week_win_probability keeps
    this week's alone). Real report, 2026-12-13: week one of a two-week
    semifinal showed 0% / 100% and its recap called it a loss."""
    entry["playoff_game"] = None
    if not entry["is_playoff"]:
        return
    game = await game_for_matchup(conn, entry["matchup_id"])
    if game is None:
        return
    home, away = entry["home"], entry["away"]

    def live(side):
        return {"score": side["score"], "projected": side["projected_total"], "share": side["remaining_share"]}

    f = playoff_frame(
        game, entry["week"], home["team_id"], away["team_id"], live(home), live(away),
        await regular_season_ppg(conn, entry["season"], entry["league_id"]), score_stdev,
    )
    entry["playoff_game"] = {
        "label": f["label"], "leg": f["leg"], "legs": f["legs"], "weeks": f["weeks"], "weeks_after": f["weeks_after"],
        "home_prior": f["my_prior"], "away_prior": f["opponent_prior"],
        "home_total": f["my_total"], "away_total": f["opponent_total"],
        "home_projected_total": f["my_projected_total"], "away_projected_total": f["opponent_projected_total"],
    }
    for side, chance in ((home, f["win_probability"]), (away, round(100 - f["win_probability"], 1))):
        side["week_win_probability"] = side["win_probability"]
        side["win_probability"] = chance


def _attach_result_streaks(entry, result_streaks):
    # ESPN-style "W2"/"L1" next to each side's record (app/domain/
    # streaks.py's get_result_streaks) — distinct from `streak`, which
    # is the 3-game hot/cold flag.
    for key in ("home", "away"):
        entry[key]["result_streak"] = result_streaks.get(entry[key]["team_id"])


def _injury_state_map(injuries) -> dict[str, str]:
    return {pid: v["state"] for pid, v in (injuries or {}).items()}


def _rivalry_dict(rivalry_row, h2h):
    """The all-time record comes from the real results (get_head_to_head,
    called with home's owner as a), not the rivalries row's stored
    counts, which nothing has updated since they were imported
    (2026-10-13: the Rivalries page records never moved)."""
    return {
        "name": rivalry_row["name"],
        "emoji": rivalry_row["emoji"],
        "tagline": rivalry_row["tagline"],
        "description": rivalry_row["description"],
        "tier": rivalry_row["tier"],
        "all_time_wins_home": h2h["wins_a"],
        "all_time_wins_away": h2h["wins_b"],
    }


def _matchup_entry(
    m, season, week, league_id, home_team, away_team, home_roster, away_roster,
    home_standing, away_standing, home_streak, away_streak,
    rivalry, h2h, is_gow, score_stdev,
    home_bench_crimes, away_bench_crimes, home_clutch_choke, away_clutch_choke,
    narrative, schedule_by_pro_team, home_touchdowns, away_touchdowns,
    locked_teams=frozenset(), live_status_by_pro_team_map=None, rankings=None,
    power_rank_by_team=None, game_status_by_pro_team_map=None, game_clock=None, injuries=None,
):
    """Pure assembly — every argument is already-fetched data, no DB
    access here. Shared by build_week_matchup_context (which batches
    these fetches once for the whole week) and build_matchup_detail
    (which fetches them for just the one matchup), so the week-list
    card and the full detail page can never quietly drift apart."""
    live_status_by_pro_team_map = live_status_by_pro_team_map or {}
    power_rank_by_team = power_rank_by_team or {}
    home_score, away_score = m["home_score"], m["away_score"]

    # Always shown (2026-09-25 ask) — before kickoff the scores are 0
    # and this runs purely off the two teams' projections.
    injury_states = _injury_state_map(injuries)
    home_win_probability = estimate_win_probability(
        float(home_score or 0), live_team_total(home_roster, game_clock or {}, injury_states),
        float(away_score or 0), live_team_total(away_roster, game_clock or {}, injury_states),
        score_stdev,
        remaining_share(home_roster, game_clock or {}, injury_states),
        remaining_share(away_roster, game_clock or {}, injury_states),
    )
    away_win_probability = round(100 - home_win_probability, 1)

    return {
        "matchup_id": m["matchup_id"],
        "season": season,
        "week": week,
        # Added for narrative_engine.py — career badges, chug standing,
        # and league rank are all per-league lookups, and this dict is
        # the only thing get_or_generate_narrative receives (no raw
        # matchup row to re-derive it from).
        "league_id": league_id,
        "is_playoff": m["is_playoff"],
        "is_game_of_the_week": is_gow,
        # "Season Opener" / "Rivalry Week" / "Championship Rematch" on a
        # schedule this app built (app/domain/schedule_builder.py); null
        # otherwise.
        "headline": m.get("headline"),
        "is_rivalry": rivalry is not None,
        "rivalry": _rivalry_dict(rivalry, h2h) if rivalry else None,
        "head_to_head": {
            # get_head_to_head was called with home's owner_id as
            # owner_a_id, so wins_a/"a" is always home's side here.
            "wins_home": h2h["wins_a"],
            "wins_away": h2h["wins_b"],
            "ties": h2h["ties"],
            "last_season": h2h["last_season"],
            "last_week": h2h["last_week"],
            "recent_meetings": [
                {
                    "season": g["season"],
                    "week": g["week"],
                    "home_won": g["winner"] == "a",
                    "tie": g["winner"] == "tie",
                    "home_score": g["a_score"],
                    "away_score": g["b_score"],
                }
                for g in h2h["recent_games"]
            ],
        },
        "home": _side_dict(
            home_team, home_score, home_standing, home_streak, home_roster,
            home_bench_crimes, home_clutch_choke, home_win_probability,
            schedule_by_pro_team, home_touchdowns, live_status_by_pro_team_map, rankings,
            power_rank_by_team.get(home_team["team_id"]), game_status_by_pro_team_map, game_clock, injuries,
        ),
        "away": _side_dict(
            away_team, away_score, away_standing, away_streak, away_roster,
            away_bench_crimes, away_clutch_choke, away_win_probability,
            schedule_by_pro_team, away_touchdowns, live_status_by_pro_team_map, rankings,
            power_rank_by_team.get(away_team["team_id"]), game_status_by_pro_team_map, game_clock, injuries,
        ),
        "narrative": narrative,
    }


async def _week_scoreboard_or_empty(week: int, season: int) -> list[dict]:
    # A fetch failure shouldn't break the whole matchup list, same
    # discipline as GET /team.
    try:
        return await get_week_scoreboard(week, season)
    except Exception:
        return []


async def build_week_matchup_context(conn, season: int, week: int, league_id: int = DEFAULT_LEAGUE_ID):
    matchups = [dict(m) for m in await queries.list_week_matchups(conn, season, week, league_id)]
    if not matchups:
        return {"season": season, "week": week, "game_of_the_week_matchup_id": None, "matchups": []}

    team_ids = list({m["home_team_id"] for m in matchups} | {m["away_team_id"] for m in matchups})
    # Everything below depends only on season/week/team_ids, so it all
    # goes out at once — see app/db.py's on_own_conn. One real
    # scoreboard fetch for the whole week: every matchup's roster rows share the same
    # schedule, cross-referenced by pro_team (see app/domain/nfl_schedule.py).
    # "Defense vs. position" rankings are the same bulk fetch GET /team
    # surfaces (app/routers/me.py), joined per-player by (opponent
    # pro_team, position) inside _roster_list. Teams, rosters and
    # rivalries are batched rather than fetched per matchup — the real
    # fix for the 2026-09-02 SSR-performance finding: this endpoint
    # alone measured 3.36s for a 6-matchup week, almost entirely spent
    # on ~40 small sequential round-trips inside what used to be a plain
    # `for m in matchups:` loop.
    (
        standings_rows,
        power_rank_by_team,
        streaks_by_team,
        score_stdev,
        bench_crimes_by_team,
        clutch_choke_by_team,
        touchdowns_by_team,
        games,
        rankings,
        gow,
        teams_by_id,
        rosters_by_id,
        rivalry_rows,
    ) = await asyncio.gather(
        on_own_conn(queries.get_standings, season, league_id),
        on_own_conn(get_latest_power_rank_by_team, season, team_ids, league_id),
        on_own_conn(get_team_streaks, season, team_ids),
        on_own_conn(queries.get_team_score_stdev, season, league_id),
        on_own_conn(queries.get_bench_crimes_by_team, season, week, team_ids, league_id),
        on_own_conn(get_clutch_choke_status_by_team, season, week, league_id),
        on_own_conn(queries.get_touchdowns_for_teams, season, week, team_ids),
        _week_scoreboard_or_empty(week, season),
        on_own_conn(position_rankings_queries.get_rankings, season, week),
        on_own_conn(find_game_of_the_week, season, week, matchups),
        on_own_conn(queries.get_teams, team_ids),
        on_own_conn(queries.get_rosters_for_week, season, team_ids, week),
        on_own_conn(queries.list_rivalries),
    )
    standings_by_team = {r["team_id"]: r for r in standings_rows}
    rivalry_by_pair = {frozenset({r["owner_a_id"], r["owner_b_id"]}): r for r in rivalry_rows}

    # The two reads that need a result from the batch above.
    result_streaks, injuries = await asyncio.gather(
        on_own_conn(
            get_result_streaks, season, team_ids, week, exclude_week=None if is_week_final(games) else week
        ),
        on_own_conn(
            get_injury_states, season, week,
            [r["player_id"] for roster in rosters_by_id.values() for r in roster],
        ),
    )

    schedule_by_pro_team = schedule_lookup_by_pro_team(games)
    locked_teams = locked_pro_teams(games)
    # Reuses this same `games` scoreboard fetch — no extra network
    # call. live_status_by_pro_team naturally returns nothing for any
    # team without a real in-progress game right now, safe to compute
    # for every week, live or not. Deliberately NOT
    # app.gamecast.service's own cache (see that function's own
    # docstring for why it was — 2026-09-13 fix).
    live_status_map = live_status_by_pro_team(games)
    game_status_map = game_status_by_pro_team(games)
    game_clock = game_clock_by_pro_team(games)

    gow_id = None
    if gow:
        for m in matchups:
            if m["home_team_id"] == gow["home_team_id"] and m["away_team_id"] == gow["away_team_id"]:
                gow_id = m["matchup_id"]
                break

    # head-to-head and the narrative cache read are the two remaining
    # per-matchup DB calls — genuinely per-pair/per-matchup, not
    # batchable into one query the same way teams/rosters/rivalries
    # are above. Each matchup gets its own short-lived pooled
    # connection and all matchups are assembled concurrently instead
    # of queued one after another on the single connection this
    # function was called with — a handful of brief extra connections
    # (bounded by how many matchups are in a week, typically well under
    # ten) rather than one held connection doing everything serially.
    pool = await get_pool()

    async def process(m):
        home_team = teams_by_id[m["home_team_id"]]
        away_team = teams_by_id[m["away_team_id"]]
        home_roster = rosters_by_id.get(m["home_team_id"], [])
        away_roster = rosters_by_id.get(m["away_team_id"], [])
        rivalry = rivalry_by_pair.get(frozenset({home_team["owner_id"], away_team["owner_id"]}))

        async with pool.acquire() as c:
            h2h = await queries.get_head_to_head(c, home_team["owner_id"], away_team["owner_id"], league_id)

        entry = _matchup_entry(
            m, season, week, league_id, home_team, away_team, home_roster, away_roster,
            standings_by_team.get(m["home_team_id"]), standings_by_team.get(m["away_team_id"]),
            streaks_by_team.get(m["home_team_id"], "neutral"), streaks_by_team.get(m["away_team_id"], "neutral"),
            rivalry, h2h, m["matchup_id"] == gow_id, score_stdev,
            bench_crimes_by_team.get(m["home_team_id"], []), bench_crimes_by_team.get(m["away_team_id"], []),
            clutch_choke_by_team.get(m["home_team_id"]), clutch_choke_by_team.get(m["away_team_id"]),
            None, schedule_by_pro_team,
            touchdowns_by_team.get(m["home_team_id"], []), touchdowns_by_team.get(m["away_team_id"], []),
            locked_teams, live_status_map, rankings, power_rank_by_team, game_status_map,
            game_clock, injuries,
        )
        _attach_result_streaks(entry, result_streaks)
        async with pool.acquire() as c:
            await _attach_playoff_game(c, entry, score_stdev)
        # Cache read only — never triggers a live generation here. See
        # narrative_engine.get_cached_narrative's own docstring for why
        # (up to ~7 sequential Claude calls on one page load otherwise).
        async with pool.acquire() as c:
            entry["narrative"] = await narrative_engine.get_cached_narrative(c, entry)
            entry["preview"] = await narrative_queries.get_cached_narrative(c, entry["matchup_id"], "preview")
        return entry

    results = await asyncio.gather(*(process(m) for m in matchups))

    return {"season": season, "week": week, "game_of_the_week_matchup_id": gow_id, "matchups": list(results)}


async def build_matchup_detail(conn, matchup_id: int, generate: str = "later") -> dict | None:
    """Same per-matchup shape build_week_matchup_context returns for
    one entry in its list, fetched directly for a single matchup_id
    instead of batched across a whole week — powers GET /matchups/{id}
    (the full matchup detail page, a public permalink per routers/
    league.py's own module docstring — reachable regardless of the
    visitor's own active league). Deliberately doesn't try to reuse the
    week-level batched queries (that batching exists specifically to
    avoid an N-matchup fetch storm; for exactly one matchup there's no
    storm to avoid, so fetching get_standings/get_team_streaks/etc.
    scoped to just this matchup's two teams is simpler and just as
    cheap here).

    league_id is deliberately read from the matchup row itself
    (m["league_id"]), never from the caller's session/active league —
    a permalink to a matchup in League #2 must resolve League #2's own
    standings/streaks/etc., not whatever league the visitor currently
    has active."""
    m = await queries.get_matchup(conn, matchup_id)
    if m is None:
        return None
    m = dict(m)
    season, week, league_id = m["season"], m["week"], m["league_id"]

    team_ids = [m["home_team_id"], m["away_team_id"]]

    async def game_of_the_week(c):
        week_matchups = [dict(r) for r in await queries.list_week_matchups(c, season, week, league_id)]
        return await find_game_of_the_week(c, season, week, week_matchups)

    # Independent reads go out together — see app/db.py's on_own_conn.
    (
        home_team,
        away_team,
        rosters_by_id,
        standings_rows,
        power_rank_by_team,
        streaks_by_team,
        score_stdev,
        bench_crimes_by_team,
        clutch_choke_by_team,
        touchdowns_by_team,
        games,
        rankings,
        gow,
    ) = await asyncio.gather(
        on_own_conn(queries.get_team, m["home_team_id"]),
        on_own_conn(queries.get_team, m["away_team_id"]),
        on_own_conn(queries.get_rosters_for_week, season, team_ids, week),
        on_own_conn(queries.get_standings, season, league_id),
        on_own_conn(get_latest_power_rank_by_team, season, team_ids, league_id),
        on_own_conn(get_team_streaks, season, team_ids),
        on_own_conn(queries.get_team_score_stdev, season, league_id),
        on_own_conn(queries.get_bench_crimes_by_team, season, week, team_ids, league_id),
        on_own_conn(get_clutch_choke_status_by_team, season, week, league_id),
        on_own_conn(queries.get_touchdowns_for_teams, season, week, team_ids),
        _week_scoreboard_or_empty(week, season),
        on_own_conn(position_rankings_queries.get_rankings, season, week),
        on_own_conn(game_of_the_week),
    )
    home_roster = rosters_by_id.get(m["home_team_id"], [])
    away_roster = rosters_by_id.get(m["away_team_id"], [])
    standings_by_team = {r["team_id"]: r for r in standings_rows}
    schedule_by_pro_team = schedule_lookup_by_pro_team(games)
    locked_teams = locked_pro_teams(games)
    live_status_map = live_status_by_pro_team(games)
    game_status_map = game_status_by_pro_team(games)
    game_clock = game_clock_by_pro_team(games)

    # The reads that need a result from the batch above.
    injuries, result_streaks, rivalry, h2h = await asyncio.gather(
        on_own_conn(get_injury_states, season, week, [r["player_id"] for r in home_roster + away_roster]),
        on_own_conn(
            get_result_streaks, season, team_ids, week, exclude_week=None if is_week_final(games) else week
        ),
        on_own_conn(queries.get_rivalry_for_owners, home_team["owner_id"], away_team["owner_id"], league_id),
        on_own_conn(queries.get_head_to_head, home_team["owner_id"], away_team["owner_id"], league_id),
    )
    is_gow = bool(gow and gow["home_team_id"] == m["home_team_id"] and gow["away_team_id"] == m["away_team_id"])

    entry = _matchup_entry(
        m, season, week, league_id, home_team, away_team, home_roster, away_roster,
        standings_by_team.get(m["home_team_id"]), standings_by_team.get(m["away_team_id"]),
        streaks_by_team.get(m["home_team_id"], "neutral"), streaks_by_team.get(m["away_team_id"], "neutral"),
        rivalry, h2h, is_gow, score_stdev,
        bench_crimes_by_team.get(m["home_team_id"], []), bench_crimes_by_team.get(m["away_team_id"], []),
        clutch_choke_by_team.get(m["home_team_id"]), clutch_choke_by_team.get(m["away_team_id"]),
        None, schedule_by_pro_team,
        touchdowns_by_team.get(m["home_team_id"], []), touchdowns_by_team.get(m["away_team_id"], []),
        locked_teams, live_status_map, rankings, power_rank_by_team, game_status_map,
        game_clock, injuries,
    )
    _attach_result_streaks(entry, result_streaks)
    await _attach_playoff_game(conn, entry, score_stdev)
    # The one path allowed to trigger a generation — a single matchup per
    # request, a bounded cost — but in the background, never holding up
    # this response. See narrative_engine.
    # get_cached_narrative_or_generate_later's own docstring.
    if generate == "now":
        entry["narrative"] = await narrative_engine.get_or_generate_narrative(conn, entry)
    else:
        entry["narrative"] = await narrative_engine.get_cached_narrative_or_generate_later(conn, entry)
    # The pre-game write-up stays readable after kickoff and next to the
    # recap (2026-10-22): `narrative` only ever holds the current one.
    entry["preview"] = await narrative_queries.get_cached_narrative(conn, matchup_id, "preview")
    return entry


async def generate_week_previews(conn, season: int, week: int, league_id: int) -> int:
    """Write every matchup's pre-game write-up for a week ahead of time
    (the week flip, app/scheduler.py), so each matchup has one even if
    nobody opened it before kickoff. Cached ones are skipped for free.
    Returns how many matchups now have one."""
    ids = await conn.fetch(
        "SELECT id FROM matchups WHERE season = $1 AND week = $2 AND league_id = $3 ORDER BY id",
        season, week, league_id,
    )
    done = 0
    for row in ids:
        entry = await build_matchup_detail(conn, row["id"], generate="now")
        if entry and entry.get("preview"):
            done += 1
    return done
