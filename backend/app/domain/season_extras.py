"""
Season analytics, part two (2026-12-07): what season_analytics.compute
doesn't cover — schedule luck, start/sit calls against the projections,
dead starts, close games, NFL team exposure, touchdown share, and how
each team was built (draft, waivers, trades) — plus the end-of-season
highlights and the career view across seasons.

All pure functions over the same weekly lineup rows season_analytics
loads, plus the league's draft and roster moves. Those come from the
app's own tables for a league drafted here, and from history_draft_picks
/ history_moves for a league imported from ESPN or Sleeper
(app/domain/league_history.py). A section whose inputs a season doesn't
have (touchdowns before 2026, a draft never imported) is None, never a
guess.
"""
import json
from collections import defaultdict

from app.domain.best_ball import optimal_lineup
from app.domain.roster_slots import BENCH_SLOT_LABEL, IR_SLOT_LABEL, TAXI_SLOT_LABEL, is_eligible_for_slot

_OUT = {BENCH_SLOT_LABEL, IR_SLOT_LABEL, TAXI_SLOT_LABEL}
CLOSE_GAME = 10.0
# A pickup or draft pick that started this many weeks for the team "hit".
HIT_STARTS = 3
# Share of a week's starters that need a real projection for a start/sit call to count.
PROJECTION_COVERAGE = 0.8


def _r(x: float, places: int = 1) -> float:
    return round(x, places) + 0.0


def _starters(lineup: list[dict]) -> list[dict]:
    return [p for p in lineup if p["lineup_slot"] not in _OUT]


def started_points(lineup_by: dict[tuple, list[dict]]) -> dict[tuple, dict]:
    """{(team_id, player_key): {points, starts, name, position}} — what
    each player gave the team as a starter."""
    out: dict[tuple, dict] = {}
    for (tid, _w), lineup in lineup_by.items():
        for p in _starters(lineup):
            e = out.setdefault((tid, p["player_key"]), {"points": 0.0, "starts": 0, "name": p["player_name"], "position": p["position"]})
            e["points"] += float(p["points"] or 0)
            e["starts"] += 1
    return out


# ------------------------------------------------------------ 1. schedules

def schedule_swap(scores: list[dict], team_ids: list[int]) -> dict[int, dict]:
    """Each team's record with every other team's schedule. With B's
    schedule, A plays B's opponent each week — and B itself the week B
    played A."""
    by = {(s["team_id"], s["week"]): s for s in scores}
    weeks = sorted({s["week"] for s in scores})
    out = {}
    for a in team_ids:
        rows = []
        for b in team_ids:
            w_ = l_ = t_ = 0
            for wk in weeks:
                mine, sched = by.get((a, wk)), by.get((b, wk))
                if not mine or not sched or sched.get("opp_team_id") is None:
                    continue
                opp = sched["opp_team_id"]
                if opp == a:
                    opp = b
                o = by.get((opp, wk))
                if not o or opp == a:
                    continue
                x, y = float(mine["score"]), float(o["score"])
                w_ += x > y
                l_ += x < y
                t_ += x == y
            rows.append({"team_id": b, "wins": w_, "losses": l_, "ties": t_})
        own = next(r for r in rows if r["team_id"] == a)
        others = [r for r in rows if r["team_id"] != a]
        if not others:
            out[a] = None
            continue
        key = lambda r: r["wins"] + r["ties"] / 2
        best, worst = max(others, key=key), min(others, key=key)
        out[a] = {
            "own": own,
            "best": best,
            "worst": worst,
            # How many of the league's schedules would have given this team more wins than its own.
            "better_schedules": sum(1 for r in others if key(r) > key(own)),
            "by_schedule": rows,
        }
    return out


# --------------------------------------------------------- 2. gut vs model

def gut_calls(lineup_by: dict[tuple, list[dict]], roster_slots: dict[str, int]) -> dict[int, dict]:
    """The lineup the projections would have set, against the one the
    manager set. A week the two differ is a gut call; net is what the
    manager's lineup scored minus what the projection lineup would have."""
    out: dict[int, dict] = defaultdict(lambda: {"calls": 0, "weeks": 0, "net": 0.0, "won": 0, "lost": 0, "best": None, "worst": None, "_proj": 0})
    for (tid, wk), lineup in lineup_by.items():
        e = out[tid]
        starters = _starters(lineup)
        # Only weeks the projections really cover (a Sleeper league's box
        # scores carry none at all — every projection is 0).
        if not starters or sum(1 for p in starters if p.get("projected")) < PROJECTION_COVERAGE * len(starters):
            continue
        e["_proj"] += 1
        players = [{"sleeper_player_id": p["player_key"], "position": p["position"], "lineup_slot": p["lineup_slot"],
                    "value": float(p.get("projected") or 0)} for p in lineup]
        model = optimal_lineup(players, roster_slots)
        mine = {p["player_key"] for p in _starters(lineup)}
        theirs = {k for k, slot in model.items() if slot not in _OUT}
        if mine == theirs:
            continue
        pts = {p["player_key"]: float(p["points"] or 0) for p in lineup}
        net = sum(pts[k] for k in mine) - sum(pts[k] for k in theirs)
        e["calls"] += len(mine - theirs)
        e["weeks"] += 1
        e["net"] += net
        e["won"] += net > 0
        e["lost"] += net < 0
        started = sorted(mine - theirs)
        sat = sorted(theirs - mine)
        call = {"week": wk, "net": _r(net),
                "started": [next(p["player_name"] for p in lineup if p["player_key"] == k) for k in started],
                "over": [next(p["player_name"] for p in lineup if p["player_key"] == k) for k in sat]}
        if e["best"] is None or net > e["best"]["net"]:
            e["best"] = call
        if e["worst"] is None or net < e["worst"]["net"]:
            e["worst"] = call
    return {tid: None if not e["_proj"] else {k: (_r(v) if k == "net" else v) for k, v in e.items() if k != "_proj"} for tid, e in out.items()}


# ----------------------------------------------------------- 3. dead starts

def dead_starts(lineup_by: dict[tuple, list[dict]]) -> dict[int, dict]:
    """A starter who didn't play: no stat line at all, or zero points
    with a zero projection (a bye or a ruled-out player). points_lost is
    what the best eligible bench player who did play scored instead."""
    out: dict[int, dict] = defaultdict(lambda: {"count": 0, "points_lost": 0.0, "players": []})
    for (tid, wk), lineup in sorted(lineup_by.items(), key=lambda kv: kv[0][1]):
        bench = sorted((p for p in lineup if p["lineup_slot"] == BENCH_SLOT_LABEL and p["points"]), key=lambda p: -float(p["points"]))
        used = set()
        for p in _starters(lineup):
            dead = p["points"] is None or (float(p["points"]) == 0 and not p.get("projected"))
            if not dead:
                continue
            e = out[tid]
            e["count"] += 1
            sub = next((b for b in bench if b["player_key"] not in used and is_eligible_for_slot(b["position"] or "", p["lineup_slot"])), None)
            if sub:
                used.add(sub["player_key"])
                e["points_lost"] += float(sub["points"])
            e["players"].append({"week": wk, "name": p["player_name"], "lost": _r(float(sub["points"])) if sub else 0.0})
    return {tid: {**e, "points_lost": _r(e["points_lost"])} for tid, e in out.items()}


# ---------------------------------------------------------- 4. close games

def close_games(scores: list[dict], margin: float = CLOSE_GAME) -> dict[int, dict]:
    out: dict[int, dict] = defaultdict(lambda: {"wins": 0, "losses": 0})
    for s in scores:
        if s.get("opp_score") is None:
            continue
        diff = float(s["score"]) - float(s["opp_score"])
        if diff != 0 and abs(diff) < margin:
            out[s["team_id"]]["wins" if diff > 0 else "losses"] += 1
    return dict(out)


# ------------------------------------------------------------ 5. NFL teams

def nfl_exposure(lineup_by: dict[tuple, list[dict]]) -> dict[int, dict]:
    pts: dict[int, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for (tid, _w), lineup in lineup_by.items():
        for p in _starters(lineup):
            if p.get("pro_team"):
                pts[tid][p["pro_team"]] += float(p["points"] or 0)
    out = {}
    for tid, by in pts.items():
        total = sum(by.values())
        top = sorted(by.items(), key=lambda kv: -kv[1])[:3]
        out[tid] = {"teams": len(by), "top": [{"team": t, "points": _r(v), "share": _r(100 * v / total) if total else None} for t, v in top]}
    return out


# ----------------------------------------------------------- 6. touchdowns

_TD_KEYS = ("pass_td", "rush_td", "rec_td", "ret_td")


def touchdown_share(lineup_by: dict[tuple, list[dict]], rules: dict[str, float]) -> dict[int, dict | None]:
    """Share of starters' points that came from touchdowns. Needs stat
    lines (this app has them from 2026); a team whose started points are
    under 90% covered by them gets None."""
    out = {}
    agg: dict[int, list[float]] = defaultdict(lambda: [0.0, 0.0, 0.0, 0])  # td pts, covered pts, all pts, tds
    for (tid, _w), lineup in lineup_by.items():
        for p in _starters(lineup):
            pts = float(p["points"] or 0)
            a = agg[tid]
            a[2] += pts
            stats = p.get("raw_stats")
            if stats is None:
                continue
            if isinstance(stats, str):
                stats = json.loads(stats)
            a[1] += pts
            for k in _TD_KEYS:
                n = float(stats.get(k) or 0)
                a[0] += n * rules.get(k, 6.0 if k != "pass_td" else 4.0)
                a[3] += n
    for tid, (td, covered, total, n) in agg.items():
        if not total or covered / total < 0.9:
            out[tid] = None
        else:
            out[tid] = {"td_points": _r(td), "share": _r(100 * td / covered), "touchdowns": int(n)}
    return out


# ------------------------------------------------ 7-10. how teams were built

def _acquisition(team_id: int, key: str, drafted: set, traded_in: set, added: set) -> str:
    """How a player reached this team. "unrecorded": no draft pick, add
    or trade on file (a league's own move log can start after the
    season did, and a commissioner can move a player by hand)."""
    if (team_id, key) in drafted:
        return "draft"
    if (team_id, key) in traded_in:
        return "trade"
    if (team_id, key) in added:
        return "pickup"
    return "unrecorded"


def team_building(lineup_by: dict[tuple, list[dict]], draft: list[dict], moves: list[dict], team_ids: list[int]) -> dict:
    """draft: team_id, player_key, name, position, round, pick_number,
    is_keeper. moves: team_id, kind (add/drop/trade_in/trade_out),
    player_key, name, bid, partner_team_id, trade_key."""
    sp = started_points(lineup_by)
    drafted = {(d["team_id"], d["player_key"]) for d in draft}
    traded_in = {(m["team_id"], m["player_key"]) for m in moves if m["kind"] == "trade_in"}
    added = {(m["team_id"], m["player_key"]) for m in moves if m["kind"] == "add"}
    weeks = sorted({w for (_t, w) in lineup_by})
    last = weeks[-1] if weeks else None

    # 7. Draft-day DNA
    dna = {}
    for tid in team_ids:
        by: dict[str, float] = defaultdict(float)
        for (t, key), v in sp.items():
            if t == tid:
                by[_acquisition(tid, key, drafted, traded_in, added)] += v["points"]
        total = sum(by.values())
        picks = [d for d in draft if d["team_id"] == tid]
        final = {p["player_key"] for p in lineup_by.get((tid, last), [])} if last is not None else set()
        dna[tid] = None if not draft else {
            "points": {k: _r(by.get(k, 0.0)) for k in ("draft", "pickup", "trade", "unrecorded")},
            "share": {k: _r(100 * by.get(k, 0.0) / total) if total else None for k in ("draft", "pickup", "trade", "unrecorded")},
            "drafted": len(picks),
            "still_rostered": sum(1 for d in picks if d["player_key"] in final),
            "last_week": last,
        }

    # 8. Draft value by round
    draft_out = {tid: None for tid in team_ids}
    if draft:
        pts_of = lambda d: sp.get((d["team_id"], d["player_key"]), {}).get("points", 0.0)
        round_avg: dict[int, float] = {}
        by_round: dict[int, list[float]] = defaultdict(list)
        # Keepers are logged in a late round they were never really picked
        # in, so they'd skew that round's average: kept out of it.
        for d in draft:
            if not d["is_keeper"]:
                by_round[d["round"]].append(pts_of(d))
        round_avg = {r: sum(v) / len(v) for r, v in by_round.items()}
        totals = {}
        for tid in team_ids:
            picks = []
            for d in sorted((d for d in draft if d["team_id"] == tid), key=lambda d: d["pick_number"]):
                p = pts_of(d)
                starts = sp.get((tid, d["player_key"]), {}).get("starts", 0)
                avg = round_avg.get(d["round"])
                picks.append({"round": d["round"], "pick": d["pick_number"], "name": d["name"], "position": d["position"],
                              "is_keeper": d["is_keeper"], "points": _r(p), "starts": starts,
                              "vs_round": None if d["is_keeper"] or avg is None else _r(p - avg)})
            totals[tid] = sum(p["points"] for p in picks)
            if not picks:
                continue
            fresh = [p for p in picks if p["vs_round"] is not None]
            early = [p for p in fresh if p["round"] <= 5] or fresh
            best = max(fresh, key=lambda p: p["vs_round"]) if fresh else None
            bust = min(early, key=lambda p: p["vs_round"]) if early else None
            draft_out[tid] = {
                "points": _r(totals[tid]),
                "hits": sum(1 for p in picks if p["starts"] >= HIT_STARTS),
                "picks": len(picks),
                "best": best if best and best["vs_round"] > 0 else None,
                # A bust has to fall short of its round; an early pick that beat it isn't one.
                "bust": bust if bust and bust["vs_round"] < 0 else None,
                "keepers": [p for p in picks if p["is_keeper"]],
                "by_round": picks,
            }
        order = sorted(totals.values(), reverse=True)
        for tid, d in draft_out.items():
            if d:
                d["rank"] = order.index(totals[tid]) + 1

    # 9. Waiver report
    waivers = {}
    for tid in team_ids:
        adds = [m for m in moves if m["team_id"] == tid and m["kind"] == "add"]
        drops = [m for m in moves if m["team_id"] == tid and m["kind"] == "drop"]
        pickups = {}
        for m in adds:
            if (tid, m["player_key"]) in drafted:
                continue
            v = sp.get((tid, m["player_key"]))
            pickups[m["player_key"]] = {"name": m["name"], "position": m["position"], "points": _r(v["points"]) if v else 0.0, "starts": v["starts"] if v else 0}
        bids = [m["bid"] for m in adds if m.get("bid")]
        pickup_points = sum(p["points"] for p in pickups.values())
        spent = sum(bids)
        waivers[tid] = {
            "adds": len(adds), "drops": len(drops),
            "became_starters": sum(1 for p in pickups.values() if p["starts"] >= HIT_STARTS),
            "points": _r(pickup_points),
            "best": max(pickups.values(), key=lambda p: p["points"]) if pickups else None,
            "faab_spent": spent if bids else None,
            "points_per_dollar": _r(pickup_points / spent, 2) if bids and spent else None,
        }

    # 10. Trade ledger: what each side's incoming players scored for it as starters.
    trades: dict[str, dict] = {}
    for m in moves:
        if m["kind"] != "trade_in":
            continue
        t = trades.setdefault(m["trade_key"], {"week": m.get("week"), "sides": {}})
        side = t["sides"].setdefault(m["team_id"], {"team_id": m["team_id"], "got": [], "points": 0.0})
        v = sp.get((m["team_id"], m["player_key"]))
        pts = v["points"] if v else 0.0
        side["got"].append({"name": m["name"], "position": m["position"], "points": _r(pts)})
        side["points"] += pts
    ledger = []
    per_team: dict[int, float] = defaultdict(float)
    for key, t in trades.items():
        sides = list(t["sides"].values())
        if len(sides) != 2:
            continue
        a, b = sides
        for s, o in ((a, b), (b, a)):
            s["net"] = _r(s["points"] - o["points"])
            s["points"] = _r(s["points"])
            per_team[s["team_id"]] += s["net"]
        ledger.append({"week": t["week"], "sides": [a, b], "winner": a["team_id"] if a["net"] > 0 else (b["team_id"] if b["net"] > 0 else None)})
    trade_by_team = {tid: {"trades": sum(1 for t in ledger if any(s["team_id"] == tid for s in t["sides"])), "net": _r(per_team.get(tid, 0.0))} for tid in team_ids}
    return {"dna": dna, "draft": draft_out, "waivers": waivers, "trades": trade_by_team, "ledger": ledger}


# -------------------------------------------------------------- highlights

def highlights(result: dict) -> list[dict]:
    """The season's headline awards from the analytics, for the
    end-of-season moment (shown live too, as "so far")."""
    teams = result["teams"]
    name = {t["team_id"]: t["team_name"] for t in teams}

    def pick(key_fn, title, line_fn, lowest=False, require=lambda t: True):
        cands = [t for t in teams if require(t)]
        vals = [(key_fn(t), t) for t in cands]
        vals = [(v, t) for v, t in vals if v is not None]
        if not vals:
            return None
        v, t = (min if lowest else max)(vals, key=lambda x: x[0])
        return {"title": title, "team_id": t["team_id"], "team_name": name[t["team_id"]], "line": line_fn(t, v)}

    out = [
        pick(lambda t: t["lineup"]["efficiency"] if t["lineup"] else None, "Lineup Genius",
             lambda t, v: f"Started {v}% of the best lineup available"),
        pick(lambda t: t["lineup"]["left_on_bench"] if t["lineup"] else None, "Bench Warmer",
             lambda t, v: f"{v} points left on the bench"),
        pick(lambda t: t["luck"]["wins_above_expected"], "Horseshoe", lambda t, v: f"{v:+} wins over what the points earned"),
        pick(lambda t: t["luck"]["wins_above_expected"], "Snakebit", lambda t, v: f"{v:+} wins under what the points earned", lowest=True),
        pick(lambda t: (t.get("schedule") or {}).get("better_schedules"), "Schedule Victim",
             lambda t, v: f"{v} other schedules would have won more"),
        pick(lambda t: (t.get("gut") or {}).get("net"), "Trust the Gut", lambda t, v: f"{v:+} points from overruling the projections"),
        pick(lambda t: (t.get("gut") or {}).get("net"), "Should Have Trusted the Model", lambda t, v: f"{v:+} points from overruling the projections", lowest=True),
        pick(lambda t: (t.get("waivers") or {}).get("points"), "Waiver Hawk", lambda t, v: f"{v} points from pickups"),
        pick(lambda t: (t.get("draft") or {}).get("points"), "Draft King", lambda t, v: f"{v} points from the draft"),
        pick(lambda t: ((t.get("draft") or {}).get("best") or {}).get("vs_round"), "Steal of the Draft",
             lambda t, v: f"{t['draft']['best']['name']}, round {t['draft']['best']['round']}: {v:+} over the round"),
        pick(lambda t: ((t.get("draft") or {}).get("bust") or {}).get("vs_round"), "Bust of the Draft",
             lambda t, v: f"{t['draft']['bust']['name']}, round {t['draft']['bust']['round']}: {v} under the round", lowest=True),
        pick(lambda t: (t.get("trades") or {}).get("net") if (t.get("trades") or {}).get("trades") else None, "Trade Shark",
             lambda t, v: f"{v:+} points from trades"),
        pick(lambda t: (t.get("dead_starts") or {}).get("count"), "Asleep at the Wheel",
             lambda t, v: f"{v} starters who didn't play", require=lambda t: (t.get("dead_starts") or {}).get("count")),
        pick(lambda t: -(t["weekly"]["spread"]) if t["weekly"] else None, "Steady Eddie",
             lambda t, v: f"±{-v} a week"),
    ]
    return [h for h in out if h]


# ------------------------------------------------------------------ career

def career(seasons: list[dict], h2h_games: list[dict], champions: dict[int, int], finishes: dict[tuple, int]) -> list[dict]:
    """seasons: build_season_analytics results, oldest first. h2h_games:
    every matchup ever (season, week, a_owner, b_owner, a_score,
    b_score, is_playoff). champions: {season: owner_id}. finishes:
    {(season, owner_id): final rank}."""
    by_owner: dict[int, dict] = {}
    for res in seasons:
        for t in res["teams"]:
            o = by_owner.setdefault(t["owner_id"], {"owner_id": t["owner_id"], "seasons": [], "wins": 0, "losses": 0, "ties": 0,
                                                     "ap_w": 0, "ap_l": 0, "pf": 0.0, "games": 0, "titles": 0})
            rec = t["luck"]["record"] or {"wins": 0, "losses": 0, "ties": 0}
            o["wins"] += rec["wins"]
            o["losses"] += rec["losses"]
            o["ties"] += rec["ties"]
            if t["luck"]["all_play"]:
                o["ap_w"] += t["luck"]["all_play"]["wins"]
                o["ap_l"] += t["luck"]["all_play"]["losses"]
            if t["weekly"]:
                o["pf"] += t["weekly"]["average"] * t["weekly"]["games"]
                o["games"] += t["weekly"]["games"]
            o["seasons"].append({
                "season": res["season"], "team_name": t["team_name"],
                "record": rec, "points_rank": t["ranks"].get("points_for"),
                "carried_by": t["carried_by"],
                "efficiency": t["lineup"]["efficiency"] if t["lineup"] else None,
                "luck": t["luck"]["wins_above_expected"],
                "draft_rank": (t.get("draft") or {}).get("rank"),
                "pickup_share": ((t.get("dna") or {}).get("share") or {}).get("pickup"),
                "finish": finishes.get((res["season"], t["owner_id"])),
                "champion": champions.get(res["season"]) == t["owner_id"],
            })
            o["titles"] += champions.get(res["season"]) == t["owner_id"]
    # Head-to-head, every game ever (playoffs too).
    h2h: dict[int, dict[int, list[int]]] = defaultdict(lambda: defaultdict(lambda: [0, 0, 0]))
    for g in h2h_games:
        a, b, x, y = g["a_owner"], g["b_owner"], float(g["a_score"]), float(g["b_score"])
        if a == b:
            continue
        ra, rb = h2h[a][b], h2h[b][a]
        if x > y:
            ra[0] += 1; rb[1] += 1
        elif x < y:
            ra[1] += 1; rb[0] += 1
        else:
            ra[2] += 1; rb[2] += 1
    out = []
    for oid, o in by_owner.items():
        effs = [s["efficiency"] for s in o["seasons"] if s["efficiency"] is not None]
        lucks = [s["luck"] for s in o["seasons"] if s["luck"] is not None]
        carried: dict[str, int] = {}
        for s in reversed(o["seasons"]):  # newest first, so a tie goes to the most recent
            if s["carried_by"]:
                carried[s["carried_by"]] = carried.get(s["carried_by"], 0) + 1
        vs = [{"owner_id": other, "wins": r[0], "losses": r[1], "ties": r[2]} for other, r in h2h[oid].items()]
        vs.sort(key=lambda r: -(r["wins"] - r["losses"]))
        ap = o["ap_w"] + o["ap_l"]
        out.append({
            "owner_id": oid,
            "seasons": o["seasons"],
            "record": {"wins": o["wins"], "losses": o["losses"], "ties": o["ties"]},
            "all_play_pct": _r(100 * o["ap_w"] / ap) if ap else None,
            "points_per_game": _r(o["pf"] / o["games"]) if o["games"] else None,
            "titles": o["titles"],
            "avg_efficiency": _r(sum(effs) / len(effs)) if effs else None,
            "career_luck": _r(sum(lucks)) if lucks else None,
            "usually_carried_by": max(carried, key=carried.get) if carried else None,
            "head_to_head": vs,
            "owns": vs[0] if vs and vs[0]["wins"] > vs[0]["losses"] else None,
            "owned_by": vs[-1] if vs and vs[-1]["losses"] > vs[-1]["wins"] else None,
        })
    out.sort(key=lambda o: (-o["titles"], -(o["all_play_pct"] or 0)))
    return out
