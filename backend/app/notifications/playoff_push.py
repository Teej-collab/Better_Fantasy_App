"""
The playoff push (2026-12-02): every team's owner gets a line for where
their team stands this week (formatter.playoff_mood: win-and-in, needs
help, chasing the 1 seed, locked, or spoiler), and a tap opens the
league's full Playoff Picture: one standings share link per league, built
live, so it's always the current picture. Sent by POST /admin/
notifications/playoff-scenarios; dry run by default.
"""
import json
import secrets

from app.domain import playoff_scenarios
from app.domain.playoffs import get_playoff_world
from app.notifications import dispatcher, formatter


async def picture_link(conn, league_id: int, season: int) -> str:
    """The league's Playoff Picture link (the same one Standings' share
    makes, so it's reused rather than made twice)."""
    return await conn.fetchval(
        """
        INSERT INTO share_links (token, league_id, kind, ref, created_by)
        VALUES ($1, $2, 'standings', $3::jsonb, NULL)
        ON CONFLICT (league_id, kind, ref) DO UPDATE SET kind = EXCLUDED.kind
        RETURNING token
        """,
        secrets.token_urlsafe(8), league_id, json.dumps({"season": season}),
    )


async def send(conn, season: int, league_ids: list[int] | None, dry_run: bool) -> dict:
    if league_ids is None:
        league_ids = [r["id"] for r in await conn.fetch("SELECT id FROM leagues ORDER BY id")]
    leagues, recipients, reached = [], [], 0
    for league_id in league_ids:
        world = await get_playoff_world(conn, season, league_id)
        found = await playoff_scenarios.get_week_scenarios(conn, season, league_id) if world else None
        if not found:
            continue
        last_week = found["week"] == world.get("regular_season_last_week")
        token = "DRY-RUN" if dry_run else await picture_link(conn, league_id, season)
        leagues.append({"league_id": league_id, "week": found["week"], "last_week": last_week, "picture": f"/s/{token}/image?f=full"})
        for team in world["teams"]:
            scenario = found["teams"].get(team["team_id"])
            if not scenario or team.get("owner_id") is None:
                continue
            mood = formatter.playoff_mood(scenario["status"], scenario["lines"])
            push = dispatcher.in_league(
                formatter.playoff_push(found["week"], last_week, mood, team["team_id"], token, league_id), league_id
            )
            delivered = 0 if dry_run else await dispatcher.send_to_owner(conn, team["owner_id"], push)
            reached += delivered
            recipients.append({
                "league_id": league_id, "owner_id": team["owner_id"], "team": team["name"], "mood": mood,
                "title": push["title"], "body": push["body"], "url": push["url"], "devices_reached": delivered,
            })
    return {"dry_run": dry_run, "leagues": leagues, "recipients": recipients, "devices_reached": reached}
