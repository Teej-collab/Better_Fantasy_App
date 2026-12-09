"""The League hub's lines in one call (2026-12-09): your own line from
every League section, so the website's rail and front page (and any
client) don't make ten requests to say "Semifinal vs Jimmy · #1 ·
Niko leads 3–2". Same wording as the app's hub
(mobile/src/components/league/LeagueHub.tsx); keep the two in step.

Every part is best-effort: one failing never blanks the others.
"""
import logging
import re

from app.domain import league_activity, playoffs
from app.queries import league as queries

logger = logging.getLogger(__name__)

TIER_ORDER = {"Legendary": 0, "Historic": 1, "Developing": 2}


def _ordinal(n: int) -> str:
    if 11 <= n % 100 <= 13:
        return f"{n}th"
    return f"{n}{ {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th') }"


def playoff_line(world: dict | None, owner_id: int | None) -> dict | None:
    """Your line from the real bracket once it exists: this round's game,
    or the champion once there is one. None before the playoffs."""
    if not world or world.get("status") != "live":
        return None
    teams = {t["team_id"]: t for t in world["teams"]}
    name = lambda tid: teams.get(tid, {}).get("name") or "TBD"  # noqa: E731
    my_team = next((t["team_id"] for t in world["teams"] if t["owner_id"] == owner_id), None)
    title = next((g for g in world["games"] if g["bracket"] == "winners" and (g.get("places") or [None])[0] == 1), None)
    if title and title.get("winner_team_id") is not None:
        won = title["winner_team_id"] == my_team
        return {"title": "You won the title" if won else f"{name(title['winner_team_id'])} won it all", "detail": "The final bracket and standings"}
    mine = sorted(
        (g for g in world["games"] if my_team is not None and my_team in (g.get("team_a_id"), g.get("team_b_id"))),
        key=lambda g: -g["round"],
    )
    if not mine:
        return {"title": "The playoffs are on", "detail": "The bracket, Your Path and What-If"}
    g = mine[0]
    me_a = g["team_a_id"] == my_team
    opp = name(g["team_b_id"] if me_a else g["team_a_id"])
    label = "Consolation" if g["label"].startswith("GmC") else re.sub(r" \d+$", "", g["label"])
    if g.get("winner_team_id") is not None:
        result = "won" if g["winner_team_id"] == my_team else "lost"
        return {"title": f"{label}: {result} vs {opp}", "detail": "Waiting on the next round · the bracket"}
    my_score = (g.get("score_a") if me_a else g.get("score_b")) or 0
    their = (g.get("score_b") if me_a else g.get("score_a")) or 0
    weeks = g.get("weeks") or []
    span = f"Weeks {weeks[0]}–{weeks[-1]}" if len(weeks) > 1 else f"Week {weeks[0]}" if weeks else ""
    started = my_score + their > 0
    return {
        "title": f"{label} vs {opp}",
        "detail": f"{my_score:.1f}–{their:.1f}" if started else f"{span} · the bracket, Your Path and What-If",
    }


def describe_move(item: dict) -> dict:
    if item.get("kind") == "trade":
        return {"title": f"{item.get('proposing_owner_name')} ↔ {item.get('receiving_owner_name')}", "detail": "Latest trade"}
    who = item.get("owner_name")
    if item.get("added_player_name"):
        return {"title": f"{who} added {item['added_player_name']}", "detail": "Off waivers" if item.get("source") == "waiver" else "Latest pickup"}
    if item.get("dropped_player_name"):
        return {"title": f"{who} dropped {item['dropped_player_name']}", "detail": "Latest drop"}
    return {"title": who, "detail": "Latest move"}


def scoring_summary(rules: dict[str, float]) -> list[str]:
    """The app's scoringSummary (mobile/src/lib/scoringDisplay.ts)."""
    out = []
    rec = rules.get("rec", 0)
    out.append("PPR" if rec == 1 else "Half PPR" if rec == 0.5 else "Standard (no PPR)" if rec == 0 else f"{rec:g} per catch")
    if rules.get("pass_td"):
        out.append(f"{rules['pass_td']:g}-pt passing TDs")
    if rules.get("te_rec"):
        out.append(f"TE premium {rules['te_rec']:g}")
    if rules.get("fg_yds"):
        out.append("FGs by distance")
    return out


async def build_league_hub(conn, season: int, league_id: int, owner_id: int | None) -> dict:
    hub: dict = {"season": season}

    async def part(key, fn):
        try:
            hub[key] = await fn()
        except Exception:
            logger.warning("League hub part %s failed (season %s, league %s)", key, season, league_id, exc_info=True)
            hub[key] = None

    async def standings():
        rows = [dict(r) for r in await queries.get_standings(conn, season, league_id)]
        team_id = await _my_team_id(conn, season, league_id, owner_id)
        mine = next(((i, r) for i, r in enumerate(rows) if r["team_id"] == team_id), None)
        if mine is None:
            return {"title": None, "teams": len(rows)}
        i, r = mine
        place = r.get("final_rank") or i + 1
        record = f"{r['wins']}-{r['losses']}" + (f"-{r['ties']}" if r["ties"] else "")
        return {"title": f"{_ordinal(place)} · {record}", "teams": len(rows)}

    async def playoffs_part():
        return playoff_line(await playoffs.get_playoff_world(conn, season, league_id), owner_id)

    async def schedule():
        team_id = await _my_team_id(conn, season, league_id, owner_id)
        current, _frozen = await queries.get_week_state(conn, season)
        if team_id is None or current is None:
            return None
        row = await conn.fetchrow(
            """
            SELECT m.week, m.is_playoff,
                   COALESCE(o.goes_by, split_part(o.display_name, ' ', 1)) AS opponent
            FROM matchups m
            JOIN teams_by_season t ON t.id = CASE WHEN m.home_team_id = $3 THEN m.away_team_id ELSE m.home_team_id END
            JOIN owners o ON o.owner_id = t.owner_id
            WHERE m.season = $1 AND m.league_id = $2 AND $3 IN (m.home_team_id, m.away_team_id) AND m.week >= $4
            ORDER BY m.week LIMIT 1
            """,
            season, league_id, team_id, current,
        )
        if row is None:
            return None
        return {"title": f"Week {row['week']} · vs {row['opponent']}", "live": row["week"] == current}

    async def power():
        team_id = await _my_team_id(conn, season, league_id, owner_id)
        rows = await conn.fetch(
            "SELECT week, power_rank FROM weekly_team_stats WHERE season = $1 AND league_id = $2 AND team_id = $3 "
            "AND power_rank IS NOT NULL ORDER BY week DESC LIMIT 2",
            season, league_id, team_id,
        )
        if not rows:
            return None
        now = rows[0]["power_rank"]
        prev = rows[1]["power_rank"] if len(rows) > 1 else None
        moved = (
            "Power rankings" if prev is None
            else f"Up {prev - now} from last week" if now < prev
            else f"Down {now - prev} from last week" if now > prev
            else "Same as last week"
        )
        return {"title": f"#{now}", "detail": moved}

    async def rivalries():
        rows = await queries.list_rivalries(conn, league_id)
        # Your biggest rivalry leads (the app's hub does the same).
        mine = sorted(
            (r for r in rows if owner_id in (r["owner_a_id"], r["owner_b_id"])),
            key=lambda r: TIER_ORDER.get(r["tier"], 9),
        )
        if not mine:
            return {"title": None, "detail": "Every rivalry in the league", "count": len(rows)}
        r = mine[0]
        h2h = await queries.get_head_to_head(conn, r["owner_a_id"], r["owner_b_id"], league_id)
        me_a = r["owner_a_id"] == owner_id
        mine_w, their_w = (h2h["wins_a"], h2h["wins_b"]) if me_a else (h2h["wins_b"], h2h["wins_a"])
        rival = await conn.fetchval(
            "SELECT COALESCE(goes_by, split_part(display_name, ' ', 1)) FROM owners WHERE owner_id = $1",
            r["owner_b_id"] if me_a else r["owner_a_id"],
        )
        lead = "You lead" if mine_w > their_w else f"{rival} leads" if mine_w < their_w else "Tied"
        more = f" · +{len(mine) - 1} more" if len(mine) > 1 else ""
        return {"title": r["name"], "detail": f"{lead} {max(mine_w, their_w)}–{min(mine_w, their_w)}{more}", "count": len(rows)}

    async def activity():
        items = await league_activity.get_league_activity(conn, season, league_id, 1)
        return describe_move(items[0]) if items else None

    async def scoring():
        rows = await conn.fetch(
            "SELECT stat_category, points_per_unit FROM league_scoring_rules WHERE league_id = $1 AND season = $2",
            league_id, season,
        )
        return scoring_summary({r["stat_category"]: float(r["points_per_unit"]) for r in rows})

    for key, fn in (
        ("standings", standings), ("playoffs", playoffs_part), ("schedule", schedule), ("power", power),
        ("rivalries", rivalries), ("activity", activity), ("scoring", scoring),
    ):
        await part(key, fn)
    return hub


async def _my_team_id(conn, season: int, league_id: int, owner_id: int | None) -> int | None:
    if owner_id is None:
        return None
    return await conn.fetchval(
        "SELECT id FROM teams_by_season WHERE season = $1 AND league_id = $2 AND owner_id = $3", season, league_id, owner_id,
    )
