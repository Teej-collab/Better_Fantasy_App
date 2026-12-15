"""
One playoff game, whole (2026-12-15). A playoff round can span weeks
(league_playoff_settings.weeks_per_matchup — the Weekend League plays
two-week rounds), and the bracket decides it on the points summed across
them. Every per-week surface (the home card, the Lock Screen Live
Activity, the matchup page, recaps) used to show only this week's
matchup, so week one of a semifinal read as a finished loss: "0% to
win", "loses by 8.8". Real report from the league, 2026-12-13.

This is the single place that turns one week's live matchup into the
whole game: the round's name, which week of the game this is, each
side's running total, each side's projected game total, and the chance
to advance. app/domain/playoff_live.py (the Living Bracket) uses the
same math, so the bracket and the home card can never disagree.

Chance model: win_probability.py's normal model over the whole game.
Each team's final = points already in the game (earlier weeks) + this
week's live projected total + each week still to come at the team's
regular-season scoring average. The spread is the league's weekly score
deviation scaled by how much of the game is still to be played — this
week's unplayed share plus one for every week to come. A game that's
still undecided never shows 0 or 100.
"""
import math

from app.domain.playoffs import bracket_spec
from app.queries import league as league_queries

_CAP = 99.9
_DEFAULT_STDEV = 25.0


async def game_for_matchup(conn, matchup_id: int) -> dict | None:
    """The bracket game this week's matchup belongs to, with every one of
    its weeks, or None for a regular-season (or ESPN-paired) matchup."""
    node = await conn.fetchrow(
        """
        SELECT b.id, b.code, b.season, b.league_id, b.team_a_id, b.team_b_id, b.winner_team_id
        FROM matchups m JOIN playoff_bracket_matchups b ON b.id = m.playoff_bracket_matchup_id
        WHERE m.id = $1
        """,
        matchup_id,
    )
    if node is None:
        return None
    legs = await conn.fetch(
        """
        SELECT id, week, home_team_id, away_team_id, home_score, away_score FROM matchups
        WHERE playoff_bracket_matchup_id = $1 ORDER BY week
        """,
        node["id"],
    )
    return {
        "code": node["code"],
        "label": await _label(conn, node["season"], node["league_id"], node["code"]),
        "winner_team_id": node["winner_team_id"],
        "weeks": [r["week"] for r in legs],
        "legs": [dict(r) for r in legs],
    }


async def _label(conn, season: int, league_id: int, code: str | None) -> str:
    """The round's name from the bracket's own spec (playoffs.bracket_spec).
    Numbered semifinals ("Semifinal 2") drop the number: on a card the
    round is what matters."""
    if not code:
        return "Playoffs"
    settings = await league_queries.get_playoff_settings(conn, season, league_id)
    total = await conn.fetchval("SELECT COUNT(*) FROM teams_by_season WHERE season = $1 AND league_id = $2", season, league_id)
    try:
        spec = bracket_spec(settings["playoff_team_count"], total)
    except Exception:
        spec = []
    label = next((g["label"] for g in spec if g["code"] == code), None) or "Playoffs"
    if label.startswith("Semifinal"):
        return "Semifinal"
    return label


async def regular_season_ppg(conn, season: int, league_id: int) -> dict[int, float]:
    """Each team's regular-season points per game — the guess for a week
    of a playoff game that hasn't started."""
    rows = await conn.fetch(
        """
        SELECT team_id, AVG(score)::float AS ppg FROM (
            SELECT home_team_id AS team_id, home_score AS score FROM matchups
            WHERE season = $1 AND league_id = $2 AND is_playoff = FALSE
              AND home_score IS NOT NULL AND away_score IS NOT NULL AND NOT (home_score = 0 AND away_score = 0)
            UNION ALL
            SELECT away_team_id, away_score FROM matchups
            WHERE season = $1 AND league_id = $2 AND is_playoff = FALSE
              AND home_score IS NOT NULL AND away_score IS NOT NULL AND NOT (home_score = 0 AND away_score = 0)
        ) s GROUP BY team_id
        """,
        season, league_id,
    )
    return {r["team_id"]: r["ppg"] for r in rows}


def prior_points(game: dict, week: int) -> dict[int, float]:
    """Each team's points from the game's weeks before `week`."""
    out: dict[int, float] = {}
    for r in game["legs"]:
        if r["week"] >= week:
            continue
        out[r["home_team_id"]] = out.get(r["home_team_id"], 0.0) + float(r["home_score"] or 0)
        out[r["away_team_id"]] = out.get(r["away_team_id"], 0.0) + float(r["away_score"] or 0)
    return out


def chance(mean_a: float, share_a: float, mean_b: float, share_b: float, stdev: float | None) -> float:
    """Team A's chance (0-100) to finish the game ahead. share_* is how
    much of the game each side still has to play, in weeks (this week's
    unplayed share + each week to come)."""
    sd = float(stdev) if stdev and stdev > 0 else _DEFAULT_STDEV
    # Never 0 or 100 until the bracket names a winner (frame handles that).
    spread = sd * math.sqrt(max(max(share_a, 0.0) + max(share_b, 0.0), 1e-6))
    diff = mean_a - mean_b
    p = 100 * 0.5 * (1 + math.erf(diff / spread / math.sqrt(2)))
    return round(min(_CAP, max(100 - _CAP, p)), 1)


def frame(
    game: dict, week: int, my_team_id: int, opp_team_id: int,
    mine: dict, theirs: dict, ppg: dict[int, float], stdev: float | None,
) -> dict:
    """The whole game from one side, given this week's live numbers for
    each side: {"score", "projected", "share"} (share = this week's
    unplayed share, 0..1)."""
    prior = prior_points(game, week)
    weeks_after = len([w for w in game["weeks"] if w > week])
    leg = game["weeks"].index(week) + 1 if week in game["weeks"] else None

    def side(team: int, live: dict) -> tuple[float, float, float]:
        score = float(live.get("score") or 0)
        projected = max(score, float(live.get("projected") or score))
        total = prior.get(team, 0.0) + score
        mean = prior.get(team, 0.0) + projected + weeks_after * ppg.get(team, projected)
        return total, mean, float(live.get("share") or 0.0) + weeks_after

    my_total, my_mean, my_share = side(my_team_id, mine)
    opp_total, opp_mean, opp_share = side(opp_team_id, theirs)
    if game["winner_team_id"] is not None:
        win = 100.0 if game["winner_team_id"] == my_team_id else 0.0
    else:
        win = chance(my_mean, my_share, opp_mean, opp_share, stdev)
    return {
        "label": game["label"],
        "leg": leg,
        "legs": len(game["weeks"]),
        "weeks": game["weeks"],
        "weeks_after": weeks_after,
        "my_prior": round(prior.get(my_team_id, 0.0), 2),
        "opponent_prior": round(prior.get(opp_team_id, 0.0), 2),
        "my_total": round(my_total, 2),
        "opponent_total": round(opp_total, 2),
        "my_projected_total": round(my_mean, 2),
        "opponent_projected_total": round(opp_mean, 2),
        "win_probability": win,
    }


def _advance_phrase(label: str) -> str:
    if label == "Championship":
        return "wins the championship"
    if label.startswith(("Semifinal", "Round", "Wild Card", "Quarterfinal")):
        return f"wins the {label.lower()} and advances"
    return f"wins the {label}"


def story_facts(pg: dict | None, home_name: str, away_name: str, final: bool) -> list[str]:
    """Plain-English facts for the AI writers (narrative_engine.py's
    matchup recap/preview and the weekly recap) about a playoff game
    that spans weeks, from matchup_context's entry["playoff_game"]
    (home/away keys). Empty for a one-week game. `final` is whether this
    week's games are all over. The 2026-12-13 recap called week one of
    a two-week semifinal a loss ("still loses by 8.8") because nothing
    told it the game had a second half."""
    if not pg or (pg.get("legs") or 1) < 2 or not pg.get("leg"):
        return []
    label, leg, legs, weeks = pg["label"], pg["leg"], pg["legs"], pg["weeks"]
    span = f"weeks {', '.join(str(w) for w in weeks[:-1])} and {weeks[-1]}"
    facts = [
        f"{home_name} vs {away_name} is a {legs}-week playoff game ({label}), decided by total points "
        f"across {span}; this is week {leg} of {legs}. A single week's score decides nothing on its own"
    ]
    ht, at = pg["home_total"], pg["away_total"]
    leader, trailer = (home_name, away_name) if ht >= at else (away_name, home_name)
    margin = round(abs(ht - at), 2)
    if leg > 1:
        facts.append(
            f"Points carried in from earlier weeks of this game: {home_name} {pg['home_prior']}, {away_name} {pg['away_prior']}"
        )
    if leg < legs:
        left = legs - leg
        rest = "one more week" if left == 1 else f"{left} more weeks"
        if final:
            facts.append(
                f"After week {leg} of {legs}, {leader} leads {trailer} by {margin} on total points "
                f"({max(ht, at)} to {min(ht, at)}), with {rest} still to play. THE GAME IS NOT OVER: nobody has won, "
                f"lost, advanced or been eliminated yet — it's halftime, and {trailer} can still come back"
            )
        facts.append(
            f"Projected game totals: {home_name} {pg['home_projected_total']}, {away_name} {pg['away_projected_total']}"
        )
    elif final:
        if ht == at:
            facts.append(f"Final combined score after all {legs} weeks: {home_name} {ht}, {away_name} {at} — tied on total points")
        else:
            facts.append(
                f"Final combined score after all {legs} weeks: {leader} {max(ht, at)}, {trailer} {min(ht, at)} — "
                f"{leader} {_advance_phrase(label)} by {margin}. Only this combined score decides the game, not either week alone"
            )
    else:
        facts.append(
            f"Going into week {leg} of {legs}, the combined score is {home_name} {pg['home_prior']}, {away_name} {pg['away_prior']}"
        )
    return facts
