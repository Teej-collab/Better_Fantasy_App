"""
League history import (2026-12-07): every draft pick and roster move a
league made on ESPN or Sleeper, into history_draft_picks / history_moves
(migration 8adf1129423a says why those are apart from the app's own
draft_picks / roster_transactions).

Which seasons come from where:
- a league connected to ESPN or Sleeper: its connected season(s), from
  that connection;
- the default league's seasons played on ESPN before this app ran its
  draft (no draft_config that season): ESPN, with the env credentials
  the ESPN sync already uses.
A season this app drafted itself is never imported: its own tables are
the record.

What each source gives (checked against the real leagues 2026-12-07):
- ESPN: mDraftDetail (every pick, keepers, auction price) and
  mTransactions2 per scoring period (FREEAGENT / WAIVER / ROSTER with
  ADD and DROP items; this season's executed TRADE_PROPOSAL with TRADE
  items). For a past season ESPN keeps only the trade's accept and vote
  records, not its players, so those trades are read from the weekly
  `rosters` table instead: a player who changes teams between two
  weeks with no add by the new team was traded.
- Sleeper: /draft/{id}/picks and /league/{id}/transactions/{week}
  (waiver with its FAAB bid, free_agent, trade, commissioner).

Players resolve to this app's players by id (Sleeper ids directly, ESPN
ids through players.espn_player_id); one that doesn't keeps a
`player_key` ('espn:<id>' / the Sleeper id) and whatever name the source
or the league's own lineups give. A team that doesn't resolve is
counted and skipped, never guessed.
"""
import asyncio
import json
import logging
from collections import defaultdict
from datetime import datetime, timezone

from app.config import DEFAULT_LEAGUE_ID

logger = logging.getLogger(__name__)

# ESPN's player defaultPositionId (not its lineup slot ids).
_ESPN_POSITION = {1: "QB", 2: "RB", 3: "WR", 4: "TE", 5: "K", 16: "DEF"}
_ESPN_TX_TYPES = ["FREEAGENT", "WAIVER", "ROSTER", "TRADE_PROPOSAL", "TRADE_ACCEPT"]
_MAX_SCORING_PERIOD = 19


def _ms(ts) -> datetime | None:
    return datetime.fromtimestamp(ts / 1000, tz=timezone.utc) if ts else None


# ------------------------------------------------------------------ ESPN

def parse_espn_draft(draft: dict) -> list[dict]:
    detail = draft.get("draftDetail") or {}
    if not detail.get("drafted"):
        return []
    return [
        {
            "pick_number": p["overallPickNumber"],
            "round": p["roundId"],
            "round_pick": p["roundPickNumber"],
            "team": p["teamId"],
            "player": str(p["playerId"]),
            "is_keeper": bool(p.get("keeper")),
            "price": p.get("bidAmount") or None,
        }
        for p in detail.get("picks", [])
        if p.get("playerId") is not None
    ]


def parse_espn_transactions(transactions: list[dict]) -> tuple[list[dict], int]:
    """Moves from executed transactions, plus how many trades ESPN
    accepted without saying which players moved (a past season)."""
    moves: list[dict] = []
    seen: set[str] = set()
    accepted_without_items = 0
    for tx in transactions:
        if tx.get("id") in seen:
            continue
        seen.add(tx.get("id"))
        kind = tx.get("type")
        items = tx.get("items") or []
        if kind == "TRADE_ACCEPT" and not items:
            accepted_without_items += 1
            continue
        if tx.get("status") != "EXECUTED" or kind not in _ESPN_TX_TYPES:
            continue
        base = {"week": tx.get("scoringPeriodId") or 0, "at": _ms(tx.get("processDate") or tx.get("proposedDate")), "source_id": tx["id"]}
        for it in items:
            pid = str(it["playerId"])
            if it["type"] == "ADD":
                via = "waiver" if kind == "WAIVER" else "free_agent"
                moves.append({**base, "team": it["toTeamId"], "kind": "add", "via": via, "player": pid,
                              "bid": (tx.get("bidAmount") or None) if kind == "WAIVER" else None, "partner": None})
            elif it["type"] == "DROP":
                moves.append({**base, "team": it["fromTeamId"], "kind": "drop", "via": "drop", "player": pid, "bid": None, "partner": None})
            elif it["type"] == "TRADE":
                moves.append({**base, "team": it["toTeamId"], "kind": "trade_in", "via": "trade", "player": pid, "bid": None, "partner": it["fromTeamId"]})
                moves.append({**base, "team": it["fromTeamId"], "kind": "trade_out", "via": "trade", "player": pid, "bid": None, "partner": it["toTeamId"]})
    if any(m["via"] == "trade" for m in moves):
        accepted_without_items = 0  # the trades came with their players
    return moves, accepted_without_items


def infer_trades(weekly: dict[int, dict[str, int]], moves: list[dict]) -> list[dict]:
    """weekly: {week: {player: team}} from the league's own weekly
    lineups. A player on team A one week and team B the next, with no
    add by B in between, went A → B in a trade."""
    added = {(m["player"], m["team"], m["week"]) for m in moves if m["kind"] in ("add", "trade_in")}
    out = []
    weeks = sorted(weekly)
    for prev, cur in zip(weeks, weeks[1:]):
        for player, team in weekly[cur].items():
            was = weekly[prev].get(player)
            if was is None or was == team:
                continue
            if any((player, team, w) in added for w in range(prev, cur + 1)):
                continue
            source = f"inferred:{cur}:{min(was, team)}-{max(was, team)}"
            out.append({"week": cur, "at": None, "source_id": source, "team": team, "kind": "trade_in", "via": "trade", "player": player, "bid": None, "partner": was})
            out.append({"week": cur, "at": None, "source_id": source, "team": was, "kind": "trade_out", "via": "trade", "player": player, "bid": None, "partner": team})
    return out


# ---------------------------------------------------------------- Sleeper

def parse_sleeper_picks(picks: list[dict]) -> list[dict]:
    teams = max((p.get("draft_slot") or 0 for p in picks), default=0) or 1
    out = []
    for p in picks:
        if not p.get("player_id") or p.get("roster_id") is None:
            continue
        meta = p.get("metadata") or {}
        amount = meta.get("amount")
        out.append({
            "pick_number": p["pick_no"],
            "round": p["round"],
            "round_pick": (p["pick_no"] - 1) % teams + 1,
            "team": p["roster_id"],
            "player": str(p["player_id"]),
            "is_keeper": bool(p.get("is_keeper")),
            "price": int(amount) if amount not in (None, "") else None,
            "name": " ".join(x for x in (meta.get("first_name"), meta.get("last_name")) if x) or None,
            "position": meta.get("position"),
        })
    return out


def parse_sleeper_transactions(transactions: list[dict]) -> list[dict]:
    moves = []
    for tx in transactions:
        if tx.get("status") != "complete":
            continue
        kind = tx.get("type")
        adds = tx.get("adds") or {}
        drops = tx.get("drops") or {}
        base = {"week": tx.get("leg") or 0, "at": _ms(tx.get("status_updated") or tx.get("created")), "source_id": str(tx["transaction_id"])}
        if kind == "trade":
            for pid, roster in adds.items():
                moves.append({**base, "team": roster, "kind": "trade_in", "via": "trade", "player": str(pid), "bid": None, "partner": drops.get(pid)})
            for pid, roster in drops.items():
                moves.append({**base, "team": roster, "kind": "trade_out", "via": "trade", "player": str(pid), "bid": None, "partner": adds.get(pid)})
            continue
        via = {"waiver": "waiver", "free_agent": "free_agent", "commissioner": "commissioner"}.get(kind)
        if via is None:
            continue
        bid = (tx.get("settings") or {}).get("waiver_bid") if kind == "waiver" else None
        for pid, roster in adds.items():
            moves.append({**base, "team": roster, "kind": "add", "via": via, "player": str(pid), "bid": bid, "partner": None})
        for pid, roster in drops.items():
            moves.append({**base, "team": roster, "kind": "drop", "via": "commissioner" if kind == "commissioner" else "drop", "player": str(pid), "bid": None, "partner": None})
    return moves


# --------------------------------------------------------------- writing

async def _team_map(conn, league_id: int, season: int) -> dict[int, int]:
    rows = await conn.fetch("SELECT id, espn_team_id FROM teams_by_season WHERE league_id = $1 AND season = $2", league_id, season)
    return {r["espn_team_id"]: r["id"] for r in rows}


async def _player_map(conn, provider: str, league_id: int, season: int, ids: set[str], espn_names: dict[str, dict]) -> dict[str, dict]:
    """{source player id: {key, sleeper_player_id, name, position}}."""
    if not ids:
        return {}
    out: dict[str, dict] = {}
    if provider == "sleeper":
        rows = await conn.fetch(
            "SELECT sleeper_player_id, full_name, position FROM players WHERE sleeper_player_id = ANY($1::text[])", list(ids)
        )
        known = {r["sleeper_player_id"]: r for r in rows}
        for pid in ids:
            r = known.get(pid)
            out[pid] = {"key": pid, "sleeper_player_id": pid if r else None,
                        "name": r["full_name"] if r else None, "position": r["position"] if r else None}
        return out
    int_ids = [int(i) for i in ids]
    rows = await conn.fetch(
        """
        SELECT DISTINCT ON (espn_player_id) espn_player_id, sleeper_player_id, full_name, position
        FROM players WHERE espn_player_id = ANY($1::int[]) ORDER BY espn_player_id, sleeper_player_id
        """,
        int_ids,
    )
    known = {str(r["espn_player_id"]): r for r in rows}
    lineup_names = {
        str(r["espn_player_id"]): r
        for r in await conn.fetch(
            """
            SELECT DISTINCT ON (r.espn_player_id) r.espn_player_id, r.player_name, r.position
            FROM rosters r JOIN teams_by_season t ON t.id = r.team_id
            WHERE t.league_id = $1 AND r.season = $2 AND r.espn_player_id = ANY($3::int[])
            ORDER BY r.espn_player_id
            """,
            league_id, season, int_ids,
        )
    }
    for pid in ids:
        r, l, e = known.get(pid), lineup_names.get(pid), espn_names.get(pid) or {}
        position = (r and r["position"]) or (l and l["position"]) or e.get("position")
        out[pid] = {
            "key": r["sleeper_player_id"] if r else f"espn:{pid}",
            "sleeper_player_id": r["sleeper_player_id"] if r else None,
            "name": (r and r["full_name"]) or (l and l["player_name"]) or e.get("name"),
            "position": "DEF" if position == "D/ST" else position,
        }
    return out


async def write_season(conn, league_id: int, season: int, provider: str, picks: list[dict], moves: list[dict],
                       espn_names: dict[str, dict] | None = None) -> dict:
    """Replace this league-season's imported history. Returns counts."""
    teams = await _team_map(conn, league_id, season)
    players = await _player_map(conn, provider, league_id, season, {p["player"] for p in picks} | {m["player"] for m in moves}, espn_names or {})
    skipped_teams = 0
    pick_rows = []
    for p in picks:
        tid = teams.get(p["team"])
        if tid is None:
            skipped_teams += 1
            continue
        pl = players[p["player"]]
        pick_rows.append((league_id, season, provider, tid, p["pick_number"], p["round"], p["round_pick"], pl["key"],
                          pl["sleeper_player_id"], pl["name"] or p.get("name"), pl["position"] or p.get("position"),
                          p["is_keeper"], p["price"]))
    move_rows = []
    for m in moves:
        tid = teams.get(m["team"])
        if tid is None:
            skipped_teams += 1
            continue
        pl = players[m["player"]]
        move_rows.append((league_id, season, provider, m["week"], tid, m["kind"], m["via"], pl["key"], pl["sleeper_player_id"],
                          pl["name"], pl["position"], m["bid"], teams.get(m["partner"]) if m["partner"] is not None else None,
                          m["at"], m["source_id"]))
    async with conn.transaction():
        await conn.execute("DELETE FROM history_draft_picks WHERE league_id = $1 AND season = $2", league_id, season)
        await conn.execute("DELETE FROM history_moves WHERE league_id = $1 AND season = $2 AND provider = $3", league_id, season, provider)
        await conn.executemany(
            """
            INSERT INTO history_draft_picks (league_id, season, provider, team_id, pick_number, round, round_pick,
                player_key, sleeper_player_id, player_name, position, is_keeper, price)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            """,
            pick_rows,
        )
        await conn.executemany(
            """
            INSERT INTO history_moves (league_id, season, provider, week, team_id, kind, via, player_key,
                sleeper_player_id, player_name, position, bid, partner_team_id, occurred_at, source_id)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            ON CONFLICT (league_id, season, provider, source_id, kind, player_key) DO NOTHING
            """,
            move_rows,
        )
    kinds = defaultdict(int)
    for r in move_rows:
        kinds[r[5]] += 1
    return {
        "picks": len(pick_rows), "moves": dict(kinds), "skipped_unknown_team": skipped_teams,
        "players_unmatched": sum(1 for p in players.values() if p["sleeper_player_id"] is None),
    }


# --------------------------------------------------------------- fetching

def _espn_fetch(league_espn_id: int, season: int, cookies: dict | None) -> tuple[dict, list[dict], dict[str, dict]]:
    """Blocking (espn_api uses requests): run in a thread."""
    from espn_api.requests.espn_requests import EspnFantasyRequests

    r = EspnFantasyRequests("nfl", season, league_espn_id, cookies)
    draft = r.get_league_draft()
    transactions: list[dict] = []
    for sp in range(0, _MAX_SCORING_PERIOD + 1):
        data = r.league_get(params={"view": "mTransactions2", "scoringPeriodId": sp})
        transactions += data.get("transactions", [])
    names = {}
    try:
        for p in r.get_pro_players() or []:
            names[str(p["id"])] = {"name": p.get("fullName"), "position": _ESPN_POSITION.get(p.get("defaultPositionId"))}
    except Exception:  # names are a fallback only
        logger.warning("ESPN player list unavailable for %s", season)
    return draft, transactions, names


async def _weekly_teams(conn, league_id: int, season: int) -> dict[int, dict[str, int]]:
    """{week: {espn player id: espn team id}} from the league's own lineups."""
    rows = await conn.fetch(
        """
        SELECT r.week, r.espn_player_id, t.espn_team_id
        FROM rosters r JOIN teams_by_season t ON t.id = r.team_id
        WHERE t.league_id = $1 AND r.season = $2 AND r.espn_player_id IS NOT NULL
        """,
        league_id, season,
    )
    weekly: dict[int, dict[str, int]] = defaultdict(dict)
    for r in rows:
        weekly[r["week"]][str(r["espn_player_id"])] = r["espn_team_id"]
    return weekly


async def import_espn_season(conn, league_id: int, season: int, espn_league_id: int, cookies: dict | None) -> dict:
    draft, transactions, names = await asyncio.to_thread(_espn_fetch, espn_league_id, season, cookies)
    picks = parse_espn_draft(draft)
    moves, hidden_trades = parse_espn_transactions(transactions)
    inferred = 0
    if hidden_trades:
        extra = infer_trades(await _weekly_teams(conn, league_id, season), moves)
        inferred = sum(1 for m in extra if m["kind"] == "trade_in")
        moves += extra
    result = await write_season(conn, league_id, season, "espn", picks, moves, names)
    return {**result, "trades_hidden_by_espn": hidden_trades, "traded_players_inferred": inferred}


async def import_sleeper_season(conn, league_id: int, season: int, sleeper_league_id: str) -> dict:
    from app.providers.sleeper.league import _get

    drafts = await _get(f"/league/{sleeper_league_id}/drafts") or []
    done = [d for d in drafts if d.get("status") == "complete" and str(d.get("season")) == str(season)]
    picks = parse_sleeper_picks(await _get(f"/draft/{done[0]['draft_id']}/picks") or []) if done else []
    transactions = []
    for week in range(1, _MAX_SCORING_PERIOD):
        transactions += await _get(f"/league/{sleeper_league_id}/transactions/{week}") or []
    return await write_season(conn, league_id, season, "sleeper", picks, parse_sleeper_transactions(transactions))


async def plan(conn, league_id: int) -> list[dict]:
    """Which seasons this league imports, and from where."""
    from app.config import _require

    seasons = [r["season"] for r in await conn.fetch(
        "SELECT DISTINCT season FROM teams_by_season WHERE league_id = $1 ORDER BY season", league_id
    )]
    sleeper = await conn.fetchrow("SELECT sleeper_league_id FROM league_sleeper_connections WHERE league_id = $1", league_id)
    espn = await conn.fetchrow("SELECT * FROM league_espn_connections WHERE league_id = $1", league_id)
    active = int(_require("ACTIVE_SEASON"))
    if sleeper:
        # A Sleeper league id is one season's league.
        return [{"season": active, "provider": "sleeper", "sleeper_league_id": sleeper["sleeper_league_id"]}] if active in seasons else []
    if espn:
        from app.providers.espn.config import config_for_connection

        cfg = config_for_connection(espn, active)
        cookies = {"espn_s2": cfg.espn_s2, "SWID": cfg.swid} if cfg.espn_s2 else None
        return [{"season": s, "provider": "espn", "espn_league_id": cfg.league_id, "cookies": cookies} for s in seasons]
    if league_id == DEFAULT_LEAGUE_ID:
        from app.providers.espn.config import ESPNConfig

        cfg = ESPNConfig()
        drafted_here = {r["season"] for r in await conn.fetch("SELECT season FROM draft_config WHERE league_id = $1", league_id)}
        cookies = {"espn_s2": cfg.espn_s2, "SWID": cfg.swid}
        return [{"season": s, "provider": "espn", "espn_league_id": cfg.league_id, "cookies": cookies}
                for s in seasons if s not in drafted_here]
    return []


async def import_league_history(conn, league_id: int) -> list[dict]:
    results = []
    for step in await plan(conn, league_id):
        if step["provider"] == "sleeper":
            r = await import_sleeper_season(conn, league_id, step["season"], step["sleeper_league_id"])
        else:
            r = await import_espn_season(conn, league_id, step["season"], step["espn_league_id"], step["cookies"])
        results.append({"season": step["season"], "provider": step["provider"], **r})
        logger.info("history import league %s season %s: %s", league_id, step["season"], json.dumps(r, default=str))
    return results
