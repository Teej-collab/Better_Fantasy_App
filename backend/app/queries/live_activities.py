"""
Live Activity push tokens (migration e8a0c2d4f6b9) — the lock-screen and
Dynamic Island live score on iOS.
"""
import re


async def upsert_activity_token(
    conn, owner_id: int, league_id: int, device_id: str, token: str, activity_id: str | None, matchup_id: int | None,
    asset_dir: str | None = None,
):
    """A running Live Activity's update token. iOS can reissue it, so a
    repeat of the same activity replaces the old token instead of adding
    a second row."""
    if activity_id:
        await conn.execute(
            "UPDATE live_activity_tokens SET active = FALSE, updated_at = now() "
            "WHERE kind = 'activity' AND owner_id = $1 AND activity_id = $2 AND token <> $3",
            owner_id, activity_id, token,
        )
    await conn.execute(
        """
        INSERT INTO live_activity_tokens (owner_id, league_id, device_id, kind, token, activity_id, matchup_id, asset_dir)
        VALUES ($1, $2, $3, 'activity', $4, $5, $6, $7)
        ON CONFLICT (token) DO UPDATE SET
            owner_id = EXCLUDED.owner_id, league_id = EXCLUDED.league_id, device_id = EXCLUDED.device_id,
            activity_id = EXCLUDED.activity_id, matchup_id = EXCLUDED.matchup_id,
            asset_dir = COALESCE(EXCLUDED.asset_dir, live_activity_tokens.asset_dir),
            active = TRUE, updated_at = now()
        """,
        owner_id, league_id, device_id, token, activity_id, matchup_id, asset_dir,
    )


async def upsert_start_token(conn, owner_id: int, league_id: int, device_id: str, token: str, asset_dir: str | None = None):
    """The device's push-to-start token — one per device and account."""
    await conn.execute(
        "DELETE FROM live_activity_tokens WHERE token = $1 AND NOT (owner_id = $2 AND device_id = $3 AND kind = 'start')",
        token, owner_id, device_id,
    )
    await conn.execute(
        """
        INSERT INTO live_activity_tokens (owner_id, league_id, device_id, kind, token, asset_dir)
        VALUES ($1, $2, $3, 'start', $4, $5)
        ON CONFLICT (owner_id, device_id) WHERE kind = 'start' DO UPDATE SET
            token = EXCLUDED.token, league_id = EXCLUDED.league_id,
            asset_dir = COALESCE(EXCLUDED.asset_dir, live_activity_tokens.asset_dir),
            active = TRUE, updated_at = now()
        """,
        owner_id, league_id, device_id, token, asset_dir,
    )


async def end_activity(conn, owner_id: int, activity_id: str) -> None:
    await conn.execute(
        "UPDATE live_activity_tokens SET active = FALSE, updated_at = now() "
        "WHERE kind = 'activity' AND owner_id = $1 AND activity_id = $2",
        owner_id, activity_id,
    )


async def deactivate_device(conn, owner_id: int, device_id: str) -> None:
    """Signing out on a device: no more lock-screen updates or remote
    starts for that account there."""
    await conn.execute(
        "UPDATE live_activity_tokens SET active = FALSE, updated_at = now() WHERE owner_id = $1 AND device_id = $2",
        owner_id, device_id,
    )


async def deactivate_token(conn, token_id: int) -> None:
    await conn.execute("UPDATE live_activity_tokens SET active = FALSE, updated_at = now() WHERE id = $1", token_id)


async def list_active(conn, kind: str):
    return await conn.fetch(
        "SELECT * FROM live_activity_tokens WHERE active AND kind = $1 ORDER BY owner_id, id", kind
    )


async def record_sent(conn, token_id: int, props_json: str) -> None:
    await conn.execute(
        "UPDATE live_activity_tokens SET last_props = $2, last_sent_at = now(), updated_at = now() WHERE id = $1",
        token_id, props_json,
    )


async def has_active_activity(conn, owner_id: int, matchup_id: int) -> bool:
    return bool(
        await conn.fetchval(
            "SELECT 1 FROM live_activity_tokens WHERE active AND kind = 'activity' AND owner_id = $1 AND matchup_id = $2",
            owner_id, matchup_id,
        )
    )


async def claim_remote_start(conn, owner_id: int, matchup_id: int) -> bool:
    """True the first time only — a matchup is started remotely at most once."""
    row = await conn.fetchrow(
        "INSERT INTO live_activity_remote_starts (owner_id, matchup_id) VALUES ($1, $2) "
        "ON CONFLICT DO NOTHING RETURNING owner_id",
        owner_id, matchup_id,
    )
    return row is not None


async def resolve_activity_league(
    conn, user_id: int, owner_id: int, active_league_id: int,
    activity_id: str | None, league_id: int | None, matchup_id: int | None,
) -> tuple[int, int | None]:
    """Which league (and matchup) a Live Activity follows — one runs per
    league (2026-12-15). In order: what this activity was already
    registered as; the matchup the app names (its own league, when it's
    yours); the league the app names (when you're a member); a matchup
    the backend started remotely that has no activity yet (the phone
    can't read back what a remote start was for); else the active league."""
    if activity_id:
        known = await conn.fetchrow(
            "SELECT league_id, matchup_id FROM live_activity_tokens WHERE kind = 'activity' AND owner_id = $1 "
            "AND activity_id = $2 AND matchup_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1",
            owner_id, activity_id,
        )
        if known and matchup_id is None:
            return known["league_id"], known["matchup_id"]
    if matchup_id is not None:
        found = await conn.fetchval(
            """
            SELECT m.league_id FROM matchups m JOIN teams_by_season t ON t.id IN (m.home_team_id, m.away_team_id)
            WHERE m.id = $1 AND t.owner_id = $2
            """,
            matchup_id, owner_id,
        )
        if found is not None:
            return found, matchup_id
    if league_id is not None and await conn.fetchval(
        "SELECT 1 FROM league_members WHERE league_id = $1 AND user_id = $2", league_id, user_id
    ):
        return league_id, matchup_id
    if matchup_id is None:
        pending = await conn.fetchrow(
            """
            SELECT rs.matchup_id, m.league_id FROM live_activity_remote_starts rs
            JOIN matchups m ON m.id = rs.matchup_id
            WHERE rs.owner_id = $1 AND rs.started_at > now() - interval '6 hours'
              AND NOT EXISTS (
                  SELECT 1 FROM live_activity_tokens t
                  WHERE t.active AND t.kind = 'activity' AND t.owner_id = rs.owner_id AND t.matchup_id = rs.matchup_id
              )
            ORDER BY rs.started_at DESC LIMIT 1
            """,
            owner_id,
        )
        if pending:
            return pending["league_id"], pending["matchup_id"]
    return active_league_id, matchup_id


async def remote_start_pending(conn, owner_id: int, seconds: int = 120) -> bool:
    """A remote start for this owner went out in the last `seconds` and its
    Live Activity hasn't registered yet. Remote starts for a second league
    wait for it, so the phone's next unnamed registration can only be the
    one that's pending (resolve_activity_league)."""
    return bool(
        await conn.fetchval(
            """
            SELECT 1 FROM live_activity_remote_starts rs
            WHERE rs.owner_id = $1 AND rs.started_at > now() - make_interval(secs => $2)
              AND NOT EXISTS (
                  SELECT 1 FROM live_activity_tokens t
                  WHERE t.active AND t.kind = 'activity' AND t.owner_id = rs.owner_id AND t.matchup_id = rs.matchup_id
              )
            """,
            owner_id, seconds,
        )
    )


async def owner_league_ids(conn, owner_id: int, season: int) -> list[int]:
    rows = await conn.fetch(
        "SELECT DISTINCT league_id FROM teams_by_season WHERE owner_id = $1 AND season = $2 AND league_id IS NOT NULL ORDER BY league_id",
        owner_id, season,
    )
    return [r["league_id"] for r in rows]


async def has_active_activity_on_device(conn, owner_id: int, device_id: str) -> bool:
    """The paged Live Activity (2026-12-15): one per phone."""
    return bool(
        await conn.fetchval(
            "SELECT 1 FROM live_activity_tokens WHERE active AND kind = 'activity' AND owner_id = $1 AND device_id = $2",
            owner_id, device_id,
        )
    )


async def set_following(conn, token_id: int, league_id: int, matchup_id: int | None) -> None:
    """Which league's page a Live Activity shows (the phone's "Next" button,
    or the backend moving it off a page that's gone)."""
    await conn.execute(
        "UPDATE live_activity_tokens SET league_id = $2, matchup_id = $3, updated_at = now() WHERE id = $1",
        token_id, league_id, matchup_id,
    )


async def turn_page(conn, token: str, league_id: int, season: int) -> bool:
    """The phone turned its Live Activity to `league_id` (POST
    /push/live-activity/page). The activity's own push token is the
    credential: only that phone has it. False for an unknown token or a
    league the owner has no team in."""
    row = await conn.fetchrow(
        "SELECT id, owner_id FROM live_activity_tokens WHERE token = $1 AND kind = 'activity' AND active", token
    )
    if row is None:
        return False
    team_id = await conn.fetchval(
        "SELECT id FROM teams_by_season WHERE owner_id = $1 AND league_id = $2 AND season = $3",
        row["owner_id"], league_id, season,
    )
    if team_id is None:
        return False
    matchup_id = await conn.fetchval(
        """
        SELECT m.id FROM matchups m JOIN league_state s ON s.season = m.season AND s.current_week = m.week
        WHERE m.season = $1 AND m.league_id = $2 AND $3 IN (m.home_team_id, m.away_team_id)
        """,
        season, league_id, team_id,
    )
    await conn.execute(
        "UPDATE live_activity_tokens SET league_id = $2, matchup_id = $3, last_props = NULL, updated_at = now() WHERE id = $1",
        row["id"], league_id, matchup_id,
    )
    return True


# The first iOS build whose native code turns Live Activity pages
# (mobile/patches/expo-widgets: LiveActivityPager).
PAGING_BUILD = 12


async def device_can_page(conn, owner_id: int, device_id: str) -> bool:
    """Whether this phone's app build can turn Live Activity pages. Its
    JS arrives over the air on older builds too, but the Next button only
    works with build 12's native code, so older phones get one page.
    native_push_tokens.app_version reads "1.0.0 (12)" from build 12 on."""
    version = await conn.fetchval(
        "SELECT app_version FROM native_push_tokens WHERE owner_id = $1 AND device_id = $2 ORDER BY updated_at DESC LIMIT 1",
        owner_id, device_id,
    )
    match = re.search(r"\((\d+)\)", version or "")
    return bool(match) and int(match.group(1)) >= PAGING_BUILD
