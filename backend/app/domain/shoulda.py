"""
Shoulda coulda woulda (2026-11-29): a team's best possible lineup from
the points its roster really scored, what it left on the bench, and
whether the bench would have flipped the result — by one swap ("one leg
short", like missing the last leg of a parlay) or by several.

One calculation for the full head-to-head share picture (share_cards.
matchup_card) and the write-ups (narrative_engine), so their numbers
always match. The best lineup is best_ball.optimal_lineup over real
points. A player who didn't play (no points) never counts: starting him
over an empty-handed slot isn't a real choice anyone could have made.
"""
from app.domain.best_ball import optimal_lineup
from app.domain.league_format import get_league_format, lineups_are_automatic
from app.domain.lineup_engine import _get_roster_slots
from app.domain.roster_slots import (
    BENCH_SLOT_LABEL,
    IR_SLOT_LABEL,
    TAXI_SLOT_LABEL,
    fantasy_position,
    is_eligible_for_slot,
)

_OUT = {BENCH_SLOT_LABEL, IR_SLOT_LABEL, TAXI_SLOT_LABEL}


def best_lineup(roster: list[dict], roster_slots: dict[str, int]) -> tuple[float, dict[str, str]]:
    """roster: matchup_context's roster rows. Returns (best total, the
    best lineup's slot per player_id; anyone who didn't play is "BE")."""
    played = [
        {"sleeper_player_id": p["player_id"], "position": p["position"], "lineup_slot": p["lineup_slot"], "value": float(p["points_scored"])}
        for p in roster
        if p.get("points_scored") is not None
    ]
    slots = optimal_lineup(played, roster_slots)
    total = sum(p["value"] for p in played if slots[p["sleeper_player_id"]] not in _OUT)
    best = {p["player_id"]: slots.get(p["player_id"], BENCH_SLOT_LABEL) for p in roster}
    # IR and taxi stay where they are.
    for p in roster:
        if p["lineup_slot"] in (IR_SLOT_LABEL, TAXI_SLOT_LABEL):
            best[p["player_id"]] = p["lineup_slot"]
    return round(total, 2), best


def _one_swap(roster: list[dict], score: float, to_beat: float) -> dict | None:
    """The single bench-for-starter swap that adds the most, if it alone
    beats `to_beat`."""
    starters = [p for p in roster if p["lineup_slot"] not in _OUT]
    bench = [p for p in roster if p["lineup_slot"] == BENCH_SLOT_LABEL and p.get("points_scored") is not None]
    best = None
    for b in bench:
        for s in starters:
            if not is_eligible_for_slot(fantasy_position(b["position"]), s["lineup_slot"]):
                continue
            gain = float(b["points_scored"]) - float(s.get("points_scored") or 0)
            if gain > 0 and (best is None or gain > best[0]):
                best = (gain, b, s)
    if best is None or score + best[0] <= to_beat:
        return None
    gain, b, s = best
    return {"bench_player": b["player_name"], "started_player": s["player_name"], "margin": round(score + gain - to_beat, 1)}


def summarize(home: dict, away: dict, roster_slots: dict[str, int]) -> dict | None:
    """Both sides of a final matchup (matchup_context's side dicts, with
    `score` and `roster`). None for a tie or a side with no score."""
    if home.get("score") is None or away.get("score") is None or home["score"] == away["score"]:
        return None
    out = {}
    for key, side in (("home", home), ("away", away)):
        total, slots = best_lineup(side["roster"], roster_slots)
        out[key] = {"best": round(total, 1), "left": round(max(total - side["score"], 0), 1), "slots": slots}
    winner, loser = ("home", "away") if home["score"] > away["score"] else ("away", "home")
    w, l = (home, away) if winner == "home" else (away, home)
    out["winner"], out["loser"] = winner, loser
    out["could_have_won_by"] = round(out[winner]["best"] - l["score"], 1)
    swap = _one_swap(l["roster"], l["score"], w["score"])
    if swap:
        out["verdict"], out["swap"], out["margin"] = "one_leg", swap, swap["margin"]
    elif out[loser]["best"] > w["score"]:
        out["verdict"], out["margin"] = "bench_had_it", round(out[loser]["best"] - w["score"], 1)
    else:
        out["verdict"], out["margin"] = "no", round(w["score"] - out[loser]["best"], 1)
    out["sitters"] = [
        p["player_name"]
        for p in sorted(l["roster"], key=lambda p: -(p.get("points_scored") or 0))
        if p["lineup_slot"] == BENCH_SLOT_LABEL and out[loser]["slots"].get(p["player_id"]) not in _OUT
    ]
    return out


async def slots_unless_best_ball(conn, season: int, league_id: int) -> dict[str, int] | None:
    """The league's roster slots, or None in a best-ball league (its
    score already is the best lineup, so there's nothing to say)."""
    if lineups_are_automatic(await get_league_format(conn, league_id)):
        return None
    return await _get_roster_slots(conn, season, league_id)


def write_up_fact(names: dict[str, str], summary: dict) -> str:
    """One line for a write-up. `names`: {"home": .., "away": ..}."""
    loser, winner = names[summary["loser"]], names[summary["winner"]]
    left = summary[summary["loser"]]["left"]
    if summary["verdict"] == "one_leg":
        s = summary["swap"]
        return (
            f"One leg short (like a parlay that missed by one leg): {loser} would have beaten {winner} by "
            f"{s['margin']} just by starting {s['bench_player']} over {s['started_player']}"
        )
    if summary["verdict"] == "bench_had_it":
        return (
            f"{loser}'s bench had the win: their best possible lineup beats {winner} by {summary['margin']}, "
            f"but it took starting {', '.join(summary['sitters'][:3])} ({left} points left on the bench)"
        )
    if left >= 10:
        return f"{loser} left {left} points on the bench, and it still wouldn't have been enough: the best lineup loses by {summary['margin']}"
    return ""
