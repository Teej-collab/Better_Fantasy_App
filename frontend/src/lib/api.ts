import { nflTeamColor } from "@/lib/nfl-teams";
import type { LeagueFormat } from "@/lib/leagueFormat";
import type { ScoringCatalog } from "@/lib/leaguesApi";
import type { CareerAnalytics, SeasonAnalytics } from "@/lib/analyticsTypes";

export const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8000";

// `revalidateSeconds` opts a specific call into Next's Data Cache
// (`next: { revalidate }`) instead of the default `cache: "no-store"` —
// deliberately per-call, not a global default, since most of this
// app's data is genuinely live (scores, standings, chat) and must never
// serve a stale cached response. Only pass this for data that's
// already only as fresh as its own backend sync anyway (rivalries'
// stored win totals, the record book, award leaderboards — see each
// call site's own comment), where re-fetching fresh on every single
// page view was pure unnecessary backend/DB load for a value that
// couldn't have changed since the last request regardless (2026-09-02
// audit's Phase 3 static-generation finding). Note this caches the
// *data fetch*, not the page's rendered HTML — the routes themselves
// still render dynamically (NavBar.tsx's cookies() call in the shared
// layout forces that for the whole tree), so `export const revalidate`
// on the page itself would have been a no-op; this is the layer that
// actually avoids the redundant backend round-trip.
async function get<T>(path: string, options?: { revalidateSeconds?: number }): Promise<T> {
  const res = await fetch(
    `${API_BASE_URL}${path}`,
    options?.revalidateSeconds !== undefined
      ? { next: { revalidate: options.revalidateSeconds } }
      : { cache: "no-store" }
  );
  if (!res.ok) {
    throw new Error(`GET ${path} failed: ${res.status}`);
  }
  return res.json();
}

// Same as get(), but for endpoints that require the caller to be
// signed in (chat messages, etc.) — routed through /api/backend (see
// app/api/backend/[...path]/route.ts) rather than straight to the
// backend, since a direct browser fetch depends on the browser
// sending the backend's cross-site cookie, which Safari's ITP blocks
// by default even with SameSite=None.
async function authedGet<T>(path: string): Promise<T> {
  const res = await fetch(`/api/backend${path}`, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`GET ${path} failed: ${res.status}`);
  }
  return res.json();
}

// Server-component counterpart to authedGet() — for league-private data
// (standings, matchups, rosters, rivalries, awards, records, power
// rankings, owner profiles) now that every one of those backend routes
// requires real active-league membership (require_league_access,
// 2026-09 audit — this used to be fully public, no auth at all). Same
// explicit-cookie pattern as getMe/getMyFreeAgents: a server component
// has no ambient browser cookie jar for a bare fetch() to a separate
// origin to ride along on. Throws on 401 (not signed in) and 409 (signed
// in, no active league) same as any other failure — callers that need to
// distinguish "not authorized" from "genuinely not found" should catch
// and inspect res.status themselves rather than use this helper.
async function getServer<T>(path: string, sessionCookie: string | undefined): Promise<T> {
  if (!sessionCookie) throw new Error(`GET ${path} failed: not signed in`);
  const res = await fetch(`${API_BASE_URL}${path}`, {
    cache: "no-store",
    headers: { Cookie: `session=${sessionCookie}` },
  });
  if (!res.ok) {
    throw new Error(`GET ${path} failed: ${res.status}`);
  }
  return res.json();
}

// getServer(), but 404 (and "not signed in"/"no active league") come
// back as null instead of throwing — for pages that render a graceful
// "sign in to see this" / "not found" state rather than a hard error.
export async function getServerOrNull<T>(path: string, sessionCookie: string | undefined): Promise<T | null> {
  if (!sessionCookie) return null;
  const res = await fetch(`${API_BASE_URL}${path}`, {
    cache: "no-store",
    headers: { Cookie: `session=${sessionCookie}` },
  });
  if (res.status === 404 || res.status === 401 || res.status === 403 || res.status === 409) return null;
  if (!res.ok) {
    throw new Error(`GET ${path} failed: ${res.status}`);
  }
  return res.json();
}

export type Season = number;

export type Team = {
  team_id: number;
  espn_team_id: number;
  team_name: string;
  owner_id: number;
  owner_name: string;
};

export type StandingsRow = {
  team_id: number;
  team_name: string;
  owner_name: string;
  wins: number;
  losses: number;
  ties: number;
  points_for: string;
  points_against: string;
  // ESPN's own final-season rank (accounts for the full playoff bracket).
  // Null means the season isn't finished yet — rows are then ordered by
  // regular-season record instead. A row with final_rank === 1 is the
  // champion.
  final_rank: number | null;
  // Guillotine leagues: the week this team was cut, null while alive.
  eliminated_week?: number | null;
};

export type WeekMatchup = {
  matchup_id: number;
  is_playoff: boolean;
  home_team_id: number;
  home_team_name: string;
  home_score: string | null;
  away_team_id: number;
  away_team_name: string;
  away_score: string | null;
};

// Defense-vs-position matchup rank ("17th vs QB") — rank 1 = fewest
// fantasy points allowed to this position this season (toughest
// matchup), rank 32 = most allowed (easiest). Confirmed against real
// live ESPN data, not assumed — see backend's migration 465f0b1ffe3f.
// null whenever there's no rank to show (no game this week, D/ST, or
// this week's sync hasn't run yet) — same "just omit it" convention
// next_opponent already uses.
export type PositionRank = { rank: number; average_allowed: number } | null;

// Latest in-game injury event this week (backend app/domain/
// live_injuries.py), from ESPN's play-by-play and injury news. "returned"
// means they were hurt but came back.
export type InGameInjury = {
  state: "left" | "returned" | "questionable_return" | "doubtful_return" | "ruled_out";
  detail: string | null;
} | null;

export type RosterPlayer = {
  player_name: string;
  position: string | null;
  lineup_slot: string | null;
  // FastAPI's jsonable_encoder serializes Decimal as a JSON number, not
  // a string — this type previously said string, which was never
  // actually true at runtime (Number() on either works, so it went
  // unnoticed).
  points_scored: number | null;
  // Pregame projection — fixed for the week.
  points_projected: number | null;
  // Its NFL team is off this week.
  on_bye?: boolean;
  // Moves with the game: points so far + a pace- and injury-aware
  // projection for the rest of it (backend app/domain/live_projection.py).
  // Equals points_projected before kickoff and points_scored once final.
  live_projected: number | null;
  in_game_injury: InGameInjury;
  // Always a string (the real sleeper_player_id) now — every roster-
  // reading endpoint, including the team detail page's /teams/{id}/roster,
  // is sourced from current_rosters/roster_history (2026-09 pivot, see
  // backend/app/queries/league.py's get_roster_for_week). The `number`
  // half of this union is legacy dead weight from when the team detail
  // page read the old ESPN-synced `rosters` table directly; left as a
  // union rather than narrowed since PlayerHeadshot.tsx already
  // branches on it harmlessly either way.
  player_id: number | string | null;
  // Headshot (a team logo for a D/ST); on /teams/{id}/roster only.
  headshot_url?: string | null;
  pro_team: string | null;
  injury_status: string | null;
  next_opponent: string | null;
  game_time: string | null;
  opponent_position_rank: PositionRank;
  is_boom: boolean;
  is_bust: boolean;
  // Raw per-category stat counts behind points_scored (rec/rec_yd/
  // pass_td/def_sack/...), null until a real player_week_stats row
  // exists for this player this week — see backend/app/domain/
  // scoring_engine.py for the full category list.
  raw_stats: Record<string, number> | null;
  // Same live cross-reference MyTeamApp's own RosterEntry already has
  // (app/domain/nfl_schedule.py's live_status_by_pro_team) — only ever
  // true during a real in-progress game for this player's own real NFL
  // team, for either side of the matchup, not just the signed-in
  // user's own roster.
  on_offense: boolean;
  is_redzone: boolean;
  // "scheduled" | "in_progress" | "final" | null (no real scoreboard
  // data this week, e.g. a bye) — the matchup screen's own grey/white/
  // grey-with-score-still-white text treatment (2026-09-19, reference:
  // a real ESPN matchup screenshot) reads off this directly instead of
  // re-deriving it from game_time/points_scored, which can't tell
  // "hasn't played" apart from "playing right now."
  game_status: "scheduled" | "in_progress" | "final" | null;
};

export type TeamDetail = {
  team_id: number;
  season: number;
  espn_team_id: number;
  team_name: string;
  owner_id: number;
  owner_name: string;
  logo_url?: string | null;
  // This season's record and standings rank (2026-10).
  wins?: number;
  losses?: number;
  ties?: number;
  rank?: number;
  team_count?: number;
};

export type TeamRoster = {
  team: TeamDetail;
  week: number;
  roster: RosterPlayer[];
};

// Your active league's seasons. Since 2026-10-28 the backend answers
// only for a signed-in member (none signed out), so a server page passes
// its session cookie and the browser goes through the signed-in proxy;
// a bare call got an empty list, and every page that picks "this
// season" from it (Home, League, Standings…) showed nothing.
export function listSeasons(sessionCookie?: string): Promise<{ seasons: Season[] }> {
  if (typeof window !== "undefined") return authedGet<{ seasons: Season[] }>("/seasons");
  if (!sessionCookie) return Promise.resolve({ seasons: [] });
  return getServer<{ seasons: Season[] }>("/seasons", sessionCookie);
}

// Cached by the backend as a side effect of syncing (see league_state
// migration) — never a live ESPN call from the page. Null means no sync
// has run for that season yet, not an error.
export function getCurrentWeek(season: number) {
  return get<{ season: number; current_week: number | null }>(`/seasons/${season}/current-week`);
}

// `Math.max(...seasons)` on an empty array is `-Infinity` in JS, not an
// error — silently producing a broken link like `/seasons/-Infinity/awards`
// on a fresh league with nothing synced yet. This is the one place that
// logic lives now, returning `null` instead so every call site is forced
// to branch on "no season yet" rather than trusting a numeric-looking
// value that secretly isn't one.
export function safeLatestSeason(seasons: number[]): number | null {
  return seasons.length > 0 ? Math.max(...seasons) : null;
}

// ESPN reports current_week as 0 during preseason (not a real week) —
// the same fallback to week 1 that used to be copy-pasted identically
// across NavBar.tsx, AppTickerBar.tsx, the homepage, /weekend, and the
// Team page.
export function resolveWeek(currentWeek: number | null | undefined): number {
  return currentWeek && currentWeek >= 1 ? currentWeek : 1;
}

// Where "Awards"/"Matchups" send you when no season has synced yet at
// all — one canonical answer instead of NavBar and /weekend disagreeing
// (they used to fall back to /rivalries and /standings respectively).
export const NO_SEASON_FALLBACK_HREF = "/standings";

export function awardsHrefFor(latestSeason: number | null): string {
  return latestSeason !== null ? `/seasons/${latestSeason}/awards` : NO_SEASON_FALLBACK_HREF;
}

// 2026-09-15: used to point at the dedicated /seasons/[season]/weeks/
// [week] list page — that route is gone (Standings' own Scoreboard tab,
// WeekScoreboardBrowser.tsx, replaces it), and there's no other single
// week-agnostic "browse matchups" destination to send someone with no
// matchup of their own to view. Standings is the closest thing (its
// Scoreboard tab is one click away) and already every other "nothing
// more specific to link to" fallback in this app.
export function matchupsHrefFor(): string {
  return NO_SEASON_FALLBACK_HREF;
}

// Client-callable (DraftRoom.tsx's fallback fetch) — routed through
// /api/backend so the browser's own cookie is forwarded, now that this
// requires real active-league membership (require_league_access,
// 2026-09 audit). Server components use listTeamsServer below instead.
export function listTeams(season: number) {
  return authedGet<{ teams: Team[] }>(`/seasons/${season}/teams`);
}

export function listTeamsServer(sessionCookie: string | undefined, season: number) {
  return getServer<{ teams: Team[] }>(`/seasons/${season}/teams`, sessionCookie);
}

// The active league's own display name, for the homepage's league
// ticker label — server-only lookup (unlike lib/leaguesApi.ts's
// getMyLeagues, which is client-only via the /api/backend proxy and
// can't be called from an async server component). Null for a
// signed-out visitor or one with no active league yet, never throws.
export async function getActiveLeagueName(sessionCookie: string | undefined): Promise<string | null> {
  const body = await getServerOrNull<{ leagues: { id: number; name: string }[]; active_league_id: number | null }>(
    "/leagues/mine",
    sessionCookie
  );
  if (!body || body.active_league_id == null) return null;
  return body.leagues.find((l) => l.id === body.active_league_id)?.name ?? null;
}

export function getStandings(season: number, sessionCookie: string | undefined) {
  return getServer<{ standings: StandingsRow[]; playoff_team_count: number | null }>(
    `/seasons/${season}/standings`,
    sessionCookie
  );
}

// The real in-app playoff bracket (backend/app/domain/playoffs.py) —
// no ESPN read involved. `nodes` is empty before a commissioner has
// generated one for this season (POST /admin/playoffs/generate).
export type PlayoffBracketNode = {
  id: number;
  round: number;
  slot: number;
  team_a_id: number | null;
  team_a_name: string | null;
  team_a_seed: number | null;
  team_b_id: number | null;
  team_b_name: string | null;
  team_b_seed: number | null;
  winner_team_id: number | null;
  winner_team_name: string | null;
  // Aggregate real score across however many of this node's
  // weeks_per_matchup weeks are scored so far — string (numeric from
  // Postgres SUM), null until at least one week has a real score.
  team_a_score: string | null;
  team_b_score: string | null;
  weeks_played: number;
};

export function getPlayoffBracket(season: number, sessionCookie: string | undefined) {
  return getServer<{ season: number; nodes: PlayoffBracketNode[] }>(
    `/seasons/${season}/playoffs/bracket`,
    sessionCookie
  );
}

// "If the season ended today" — round 1's real seeded matchups,
// recomputed live from current standings on every request (backend/
// app/domain/playoffs.py's get_projected_playoff_picture). No real
// games attached; `matchups` is null once a real bracket has been
// generated (getPlayoffBracket above takes over from that point) or
// before there's enough real data to project from.
export type ProjectedPlayoffMatchup = {
  slot: number;
  team_a_id: number;
  team_a_name: string;
  team_a_seed: number;
  team_b_id: number;
  team_b_name: string;
  team_b_seed: number;
};

// Playoff chances from simulating the rest of the season and the
// playoffs (backend/app/domain/playoff_odds.py).
export type PlayoffOddsTeam = {
  team_id: number;
  playoff_pct: number;
  title_pct: number;
  first_seed_pct: number;
  toilet_bowl_pct: number;
  last_place_pct: number;
  avg_seed: number;
  projected_wins: number;
  expected_score: number;
  ppg: number | null;
};
export type PlayoffOddsFocus = {
  team_id: number;
  games_left: number;
  win_out_pct: number | null;
  by_wins: { wins: number; games_left: number; pct: number; share: number }[];
  next_game: { matchup_id: number; week: number; opponent_team_id: number; if_win_pct: number | null; if_loss_pct: number | null } | null;
  root_for: { matchup_id: number; week: number; root_for_team_id: number; against_team_id: number; pct_if_root: number; pct_if_other: number; swing: number }[];
  tiebreak: { tied_at_cut_pct: number; won_on_points_pct: number | null };
  // The realistic way in: the fewest wins that get there (from the
  // winnable games), the other results that help most, and the chance
  // with all of that locked in (re-simulated).
  best_path: {
    target_wins: number;
    games_left: number;
    win_games: { matchup_id: number; week: number; opponent_team_id: number; win_pct: number }[];
    root_for: PlayoffOddsFocus["root_for"];
    path_pct: number;
  } | null;
};
export type PlayoffOdds = { sims: number; status: "projected" | "live"; teams: PlayoffOddsTeam[]; focus: PlayoffOddsFocus | null };

export function getPlayoffOdds(season: number, sessionCookie: string | undefined) {
  return getServer<{ season: number; odds: PlayoffOdds | null }>(`/seasons/${season}/playoffs/odds`, sessionCookie);
}

export function getProjectedPlayoffPicture(season: number, sessionCookie: string | undefined) {
  return getServer<{ season: number; matchups: ProjectedPlayoffMatchup[] | null }>(
    `/seasons/${season}/playoffs/projected`,
    sessionCookie
  );
}

export function listWeekMatchups(season: number, week: number) {
  return get<{ matchups: WeekMatchup[] }>(`/seasons/${season}/weeks/${week}/matchups`);
}

export type Streak = "hot" | "cold" | "neutral";

// A team's own headline bench crime for the week, if any (worst one —
// bench_crimes rows come back ordered by points_diff DESC). Same shape
// the bench_crimes table row has; only the fields the UI actually
// reads are typed here.
export type BenchCrime = {
  bench_player: string;
  started_player: string;
  position: string;
  points_diff: number;
  severity: string;
};

export type ClutchChoke = {
  label: "clutch" | "choke";
  reason: string;
};

// A real touchdown scored by one of this side's active starters this
// week (see backend's queries.get_touchdowns_for_teams) — how many is
// almost always 1, but a rare multi-TD game shows the real count.
export type TeamTouchdown = {
  player_name: string;
  position: string | null;
  touchdowns: number;
};

export type MatchupContextSide = {
  team_id: number;
  team_name: string;
  owner_id: number;
  owner_name: string;
  // This team's own current power rank (the Standings-style #N badge)
  // — null until it has at least one ranked week.
  power_rank: number | null;
  // The fantasy team's own custom logo (owners.logo_url, set in
  // Settings) — null until an owner uploads one, same fallback-to-
  // initials convention every other avatar in this app already uses.
  logo_url: string | null;
  score: number | null;
  // Real season-to-date total (standings' own points_for) — distinct
  // from projected_total, which is just this week's starters-only
  // projection.
  season_points: number | null;
  record: string | null;
  streak: Streak;
  // ESPN-style current streak ("W2", "L1") — distinct from `streak`,
  // the 3-game hot/cold flag. Null before a first decided game.
  result_streak: string | null;
  // Live team projection (sum of starters' live_projected) — moves
  // during games. pregame_projected_total is the fixed pregame sum.
  projected_total: number | null;
  pregame_projected_total: number | null;
  roster: RosterPlayer[];
  touchdowns: TeamTouchdown[];
  bench_crime: BenchCrime | null;
  clutch_choke: ClutchChoke | null;
  // Only set once the matchup has actually started (real, non-zero
  // scores) — a meaningless 50/50 before kickoff isn't shown, same gate
  // the homepage's "Your Week" hero already uses (win_probability.py).
  win_probability: number | null;
};

export type MatchupRivalry = {
  name: string;
  emoji: string | null;
  tagline: string | null;
  description: string | null;
  tier: string | null;
  all_time_wins_home: number;
  all_time_wins_away: number;
};

export type RecentMeeting = {
  season: number;
  week: number;
  home_won: boolean;
  tie: boolean;
  home_score: number;
  away_score: number;
};

export type MatchupHeadToHead = {
  wins_home: number;
  wins_away: number;
  ties: number;
  last_season: number | null;
  last_week: number | null;
  // Oldest first, most recent last — capped at 5.
  recent_meetings: RecentMeeting[];
};

export type WeekMatchupContextItem = {
  matchup_id: number;
  season: number;
  week: number;
  is_playoff: boolean;
  is_game_of_the_week: boolean;
  // A marquee game on a schedule the app built ("Season Opener",
  // "Rivalry Week", "Championship Rematch"); null otherwise.
  headline?: string | null;
  is_rivalry: boolean;
  rivalry: MatchupRivalry | null;
  head_to_head: MatchupHeadToHead;
  home: MatchupContextSide;
  away: MatchupContextSide;
  playoff_game?: MatchupPlayoffGame | null;
  // The LLM narrative engine hasn't been turned on yet (real API cost
  // per generation) — always null for now, see TODO.md.
  narrative: string | null;
  // The pre-game write-up, kept after kickoff (null until written).
  preview?: string | null;
};

export type WeekMatchupContext = {
  season: number;
  week: number;
  game_of_the_week_matchup_id: number | null;
  matchups: WeekMatchupContextItem[];
};

export function getWeekMatchupContext(season: number, week: number, sessionCookie: string | undefined) {
  return getServer<WeekMatchupContext>(`/seasons/${season}/weeks/${week}/matchup-context`, sessionCookie);
}

// Client-callable twin of the above (authedGet -> /api/backend proxy,
// browser cookie forwarded) — StandingsScoreboard.tsx's prev/next week
// arrows page through matchups without a full route navigation, the
// same "swipe/tap and it's just there" instant feel MatchupCarousel.tsx
// already gives switching between a single week's matchups.
export function getWeekMatchupContextClient(season: number, week: number) {
  return authedGet<WeekMatchupContext>(`/seasons/${season}/weeks/${week}/matchup-context`);
}

// Same shape as one WeekMatchupContextItem — GET /matchups/{id} and
// /matchup-context's per-entry payload are built by the same backend
// assembler (app/domain/matchup_context.py's _matchup_entry), just one
// fetched directly by id instead of batched across a whole week.
// getServerOrNull, not getServer — a bad/nonexistent matchup id is a
// real 404 the page should render as one (via notFound()), not an
// uncaught throw that falls into the generic error boundary
// (2026-08-31 audit). Also folds in "not a member of this matchup's
// league" as the same 404, rather than leaking that the resource
// exists in a league the caller can't see.
export function getMatchup(matchupId: number, sessionCookie: string | undefined) {
  return getServerOrNull<WeekMatchupContextItem>(`/matchups/${matchupId}`, sessionCookie);
}

// getServerOrNull, not getServer — same reasoning as getMatchup above.
export function getTeam(teamId: number, sessionCookie: string | undefined) {
  return getServerOrNull<TeamDetail>(`/teams/${teamId}`, sessionCookie);
}

export function getTeamRoster(teamId: number, week: number, sessionCookie: string | undefined) {
  return getServer<TeamRoster>(`/teams/${teamId}/roster?week=${week}`, sessionCookie);
}

export type PeriodSummary = {
  record: string;
  pf: number;
  pa: number;
  pfpg: number;
  papg: number;
  game_count: number;
};

export type SeasonProfile = {
  team_name: string;
  regular: PeriodSummary | null;
  playoff: PeriodSummary | null;
  best_week: { week: number; score: number } | null;
  worst_week: { week: number; score: number } | null;
  avg_luck: number | null;
  avg_chaos: number | null;
  current_power_rank: number | null;
  season_awards: { award_type: string; detail: string | null }[];
};

export type Owner = {
  owner_id: number;
  display_name: string;
  // Settings > Team Logo (this league's), shown on the elite pages' cells.
  logo_url?: string | null;
  // Player-card photo (2026-10): a short-lived signed link to the private
  // bucket, only ever returned to members of this league.
  photo_url?: string | null;
  photo_version?: number | null;
  latest_team_name: string;
  seasons: number[];
};

export type CareerProfile = {
  team_name: string;
  seasons: number[];
  regular: PeriodSummary | null;
  playoff: PeriodSummary | null;
  best_week: { season: number; week: number; score: number } | null;
  worst_week: { season: number; week: number; score: number } | null;
  best_season: { season: number; record: string; pf: number } | null;
  worst_season: { season: number; record: string; pf: number } | null;
};

export type OwnerBadges = {
  championship_years: number[];
  award_summary: Record<string, number[]>;
};

export type SeasonAward = {
  award_type: string;
  detail: string | null;
  owner_id: number;
  owner_name: string;
};

export type SeasonAwardsResponse = {
  champion: { team_name: string; owner_id: number; owner_name: string } | null;
  awards: SeasonAward[];
};

export type WeeklyAwards = {
  overachiever: { team_id: number; team_name: string; diff: number } | null;
  meltdown: { team_id: number; team_name: string; diff: number } | null;
  biggest_bench_crime:
    | {
        bench_player: string;
        started_player: string;
        position: string;
        // NUMERIC in Postgres -> Decimal via asyncpg -> a JSON number
        // via FastAPI's jsonable_encoder, same as RosterPlayer's
        // points_scored/points_projected above — this was typed string
        // and every caller had to remember to wrap it in Number().
        points_diff: number;
        severity: string;
        team_name: string;
      }
    | null;
  clutch: { team_name: string; margin: number; reason: string } | null;
  choke: { team_name: string; margin: number; reason: string } | null;
  boom_leaders: { player_name: string; points_scored: number; team_name: string }[];
  bust_leaders: { player_name: string; points_scored: number; team_name: string }[];
  // tie: true -> `winner` names both teams ("A and B").
  game_of_the_week: { winner: string; score: string; tie?: boolean } | null;
};

export type Rivalry = {
  id: number;
  name: string | null;
  emoji: string | null;
  tagline: string | null;
  description: string | null;
  tier: string | null;
  all_time_wins_a: number;
  all_time_wins_b: number;
  owner_a_id: number;
  owner_a_name: string;
  owner_b_id: number;
  owner_b_name: string;
};

export function listOwners(sessionCookie: string | undefined) {
  return getServer<{ owners: Owner[] }>("/owners", sessionCookie);
}

// Client-callable (TeamProfileCard.tsx) — routed through /api/backend so
// the browser's own cookie is forwarded, now that this requires real
// active-league membership (require_league_access, 2026-09 audit).
// Server components use getSeasonProfileServer below instead.
export function getSeasonProfile(ownerId: number, season: number) {
  return authedGet<SeasonProfile | null>(`/owners/${ownerId}/profile?season=${season}`).catch(() => null);
}

export function getSeasonProfileServer(
  ownerId: number,
  season: number,
  sessionCookie: string | undefined
) {
  return getServerOrNull<SeasonProfile>(`/owners/${ownerId}/profile?season=${season}`, sessionCookie);
}

export function getCareerProfile(ownerId: number, sessionCookie: string | undefined) {
  return getServerOrNull<CareerProfile>(`/owners/${ownerId}/career`, sessionCookie);
}

export function getOwnerBadges(ownerId: number, sessionCookie: string | undefined) {
  return getServer<OwnerBadges>(`/owners/${ownerId}/badges`, sessionCookie);
}

export function getSeasonAwards(season: number, sessionCookie: string | undefined) {
  return getServer<SeasonAwardsResponse>(`/seasons/${season}/awards`, sessionCookie);
}

export function getWeeklyAwards(season: number, week: number, sessionCookie: string | undefined) {
  return getServer<WeeklyAwards>(`/seasons/${season}/weeks/${week}/awards`, sessionCookie);
}

// Real, data-driven draft grade (percentile rank of total drafted
// players.projected_points, letter-graded) plus an AI recap per team —
// computed once, shortly after a real draft completes, by
// app/scheduler.py's draft-grades job. Both fields are null/empty
// until that job has run, not an error (see app/routers/awards.py's
// season_draft_grades docstring).
export type DraftGrade = {
  season: number;
  owner_id: number;
  owner_name: string;
  total_projected_points: number;
  league_avg_projected_points: number;
  // Null on grades computed before 2026-10-27 (migration c2e4a6b8d0f3).
  starter_projected_points: number | null;
  percentile: number;
  letter_grade: string;
};

export type SeasonDraftResponse = {
  config: Record<string, unknown>;
  picks: unknown[];
  grades: DraftGrade[];
  narratives: Record<string, string | null>;
};

// Season analytics (2026-12-07): backend/app/domain/season_analytics.py.
export function getSeasonAnalytics(season: number, sessionCookie: string | undefined) {
  return getServerOrNull<SeasonAnalytics>(`/seasons/${season}/analytics`, sessionCookie);
}

export function getCareerAnalytics(sessionCookie: string | undefined) {
  return getServerOrNull<CareerAnalytics>("/analytics/career", sessionCookie);
}

export function getSeasonDraft(season: number, sessionCookie: string | undefined) {
  return getServerOrNull<SeasonDraftResponse>(`/seasons/${season}/draft-grades`, sessionCookie);
}

export type OwnerDraftGradeResponse = { grade: DraftGrade | null; narrative: string | null };

export function getOwnerDraftGrade(season: number, ownerId: number, sessionCookie: string | undefined) {
  return getServer<OwnerDraftGradeResponse>(`/seasons/${season}/owners/${ownerId}/draft-grade`, sessionCookie);
}

// `released` (recaps only): false until the Tuesday flip — only a
// commissioner gets an unreleased recap at all (backend/app/domain/
// recap_release.py), to proof or regenerate it early.
export type WeeklyNarrative = { text: string; kind: "preview" | "recap"; released?: boolean };

// Cache-only read — never triggers a live generation (see
// app/domain/narrative_engine.py's own docstrings for why). `narrative`
// is null whenever nothing's eligible/cached yet.
export function getWeeklyRecap(season: number, week: number, sessionCookie: string | undefined) {
  return getServer<{ narrative: WeeklyNarrative | null }>(`/seasons/${season}/weeks/${week}/recap`, sessionCookie);
}

export type GenerateWeeklyRecapResult = {
  weekly_narrative: WeeklyNarrative | null;
  matchup_narratives: Record<number, string>;
  // Why weekly_narrative came back null, so the button can explain
  // itself instead of silently doing nothing: "generated" means it (or
  // a cached copy) is ready; "not_eligible" means the league hasn't
  // moved past this week yet; "not_configured" means no ANTHROPIC_API_KEY;
  // "no_matchups" means there's nothing scheduled this week at all.
  status: "generated" | "not_eligible" | "not_configured" | "no_matchups";
};

// Commissioner-only bulk action (WeekRecapGenerateButton.tsx) — fills
// in every real matchup's own narrative for the week plus the new
// whole-week narrative in one request. Client-callable through
// /api/backend so the browser's own session cookie is forwarded.
export async function generateWeeklyRecap(
  season: number,
  week: number,
  force = false
): Promise<GenerateWeeklyRecapResult> {
  const qs = force ? "?force=true" : "";
  const res = await fetch(`/api/backend/seasons/${season}/weeks/${week}/recap/generate${qs}`, { method: "POST" });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Generate failed (${res.status})`);
  }
  return res.json();
}

export type RecordEntry = {
  owner_id: number;
  owner_name: string;
  team_name: string;
  season: number;
  week: number | null;
  value: number;
  opponent_team_name: string | null;
  opponent_score: number | null;
  // Only present on the "Biggest Blowout" category — the winner's own
  // score, alongside opponent_score for the loser's.
  own_score?: number;
};

export type RecordCategory = {
  key: string;
  label: string;
  emoji: string;
  unit: string;
  entries: RecordEntry[];
};

// All-time, not season-scoped — same content regardless of which
// season's Awards page you're looking at. Computed live on every
// request (app/domain/records.py), not cached, so a newly-broken
// record shows up here the moment it's synced.
// Cached — the record book only moves when a real week's results sync
// in, not on every page view. See get()'s own comment for why this is
// a per-call opt-in, not a global default.
// No longer cacheable via revalidateSeconds (removed 2026-09): this now
// requires real active-league membership (require_league_access) via an
// explicit per-request session cookie — Next's Data Cache keys purely by
// URL, not by request headers, so caching this would risk serving one
// visitor's cached response to a completely different, differently-
// authorized visitor requesting the same URL. Correctness over the
// perf win here.
export function getRecordBook(sessionCookie: string | undefined) {
  return getServer<{ categories: RecordCategory[] }>("/records", sessionCookie);
}

export type AwardWinner = {
  owner_id: number;
  owner_name: string;
  wins: number;
};

export type AwardLeaderboardCategory = {
  key: string;
  label: string;
  emoji: string;
  winners: AwardWinner[];
};

// Companion to getRecordBook() — "who's won this yearly award the most,
// across the league's whole history" for every award type
// app/domain/season_awards.py hands out, plus Season Champion
// (app/domain/awards_all_time.py). Always returns every award type the
// league offers, even ones nobody's won yet (an empty `winners` list),
// unlike the record book's categories which hide entirely when empty.
// No longer cacheable — see getRecordBook()'s identical reasoning above.
export function getAwardLeaderboards(sessionCookie: string | undefined) {
  return getServer<{ categories: AwardLeaderboardCategory[] }>("/awards/all-time", sessionCookie);
}

// ---- Power Rankings / Luck Index / Strength of Schedule
// (app/domain/power_rankings.py) — reads the power_rank/luck_score/sos
// columns app/domain/weekly_team_stats.py already computes and stores
// on every sync, backfilled for every historical season a full sync
// has run against.
export type WeekPowerRanking = {
  team_id: number;
  team_name: string;
  owner_id: number;
  owner_name: string;
  power_rank: number;
  luck_score: number | null;
  sos: number | null;
  // Positive = moved up vs. last week, negative = moved down, null if
  // there's no prior week to compare against (e.g. week 1).
  movement: number | null;
  // What's behind the rank (2026-10 overhaul, app/domain/power_rankings.py
  // get_season_context) — through this week, regular season.
  record?: string;
  standings_rank?: number;
  points_per_game?: number;
  all_play_pct?: number;
  expected_wins?: number;
  // The season's luck in wins: actual wins minus what the scores earned.
  luck_wins?: number;
  // Schedule strength so far / still to come; rank 1 = hardest.
  sos_rank?: number | null;
  sos_remaining?: number | null;
  sos_remaining_rank?: number | null;
  note?: string | null;
};

// GET /seasons/{season}/schedule (2026-11-08): the whole season, week by
// week. An upcoming week's scores are null. Same shape as the app's
// SeasonSchedule (mobile/src/lib/types.ts).
export type ScheduleSide = { team_id: number; team_name: string; owner_id: number | null; owner_name: string | null; logo_url: string | null; score: number | null };
export type ScheduleMatchup = { matchup_id: number; headline: string | null; is_playoff: boolean; home: ScheduleSide; away: ScheduleSide };
export type ScheduleWeek = { week: number; status: "final" | "live" | "upcoming"; is_playoff: boolean; matchups: ScheduleMatchup[] };
export type SeasonSchedule = { season: number; current_week: number | null; weeks: ScheduleWeek[]; records: Record<string, string> };

export function getSchedule(season: number, sessionCookie: string | undefined) {
  return getServer<SeasonSchedule>(`/seasons/${season}/schedule`, sessionCookie);
}

// Your line from every League section in one call (2026-12-09, backend
// app/domain/league_hub.py): the League rail and front page.
export type HubLine = { title: string | null; detail?: string };
export type LeagueHub = {
  season: number;
  standings: (HubLine & { teams: number }) | null;
  playoffs: HubLine | null;
  schedule: (HubLine & { live: boolean }) | null;
  power: HubLine | null;
  rivalries: (HubLine & { count: number }) | null;
  activity: HubLine | null;
  scoring: string[] | null;
};

export function getLeagueHub(season: number, sessionCookie: string | undefined) {
  return getServer<LeagueHub>(`/seasons/${season}/league-hub`, sessionCookie);
}

export function getWeekPowerRankings(season: number, week: number, sessionCookie: string | undefined) {
  return getServer<{ rankings: WeekPowerRanking[] }>(
    `/seasons/${season}/weeks/${week}/power-rankings`,
    sessionCookie
  );
}

export function getLatestPowerRankingsWeek(season: number, sessionCookie: string | undefined) {
  return getServer<{ week: number | null }>(`/seasons/${season}/power-rankings/latest-week`, sessionCookie);
}

// The most recent locked week's rankings, not the in-progress one's —
// power ranks are only decided at the Tuesday 2 PM Central flip (backend
// app/domain/week_flip.py), so the current week never has any. Empty
// before the season's first flip.
export async function getLatestPowerRankings(season: number, sessionCookie: string | undefined) {
  const { week } = await getLatestPowerRankingsWeek(season, sessionCookie);
  return week !== null ? getWeekPowerRankings(season, week, sessionCookie) : { rankings: [] };
}

export type PowerRankTrendTeam = {
  team_id: number;
  team_name: string;
  owner_id: number;
  owner_name: string;
  weeks: { week: number; power_rank: number }[];
};

export function getSeasonPowerRankingsTrend(season: number, sessionCookie: string | undefined) {
  return getServer<{ teams: PowerRankTrendTeam[] }>(`/seasons/${season}/power-rankings/trend`, sessionCookie);
}

export type PowerRankingsAllTimeEntry = { owner_id: number; owner_name: string; value: number };
export type PowerRankingsAllTimeCategory = {
  key: string;
  label: string;
  emoji: string;
  unit: string;
  entries: PowerRankingsAllTimeEntry[];
};

// Companion to getRecordBook() — computed live on every request (no
// separate table, same convention), all-time career averages/counts
// across the league's whole history, not season-scoped.
export function getAllTimePowerRankings(sessionCookie: string | undefined) {
  return getServer<{ categories: PowerRankingsAllTimeCategory[] }>("/power-rankings/all-time", sessionCookie);
}

// No longer cacheable — see getRecordBook()'s identical reasoning above.
// rivalries.all_time_wins_a/b are still stored, sync-updated columns
// (app/queries/league.py::list_rivalries), only as fresh as the last
// sync regardless — the tradeoff here is purely giving up the
// revalidateSeconds win in exchange for not risking one visitor's
// cached response leaking to a differently-authorized visitor.
export function listRivalries(sessionCookie: string | undefined) {
  return getServer<{ rivalries: Rivalry[] }>("/rivalries", sessionCookie);
}

export type YourWeekMatchup = {
  matchup_id: number;
  is_playoff: boolean;
  started: boolean;
  record: string | null;
  my_owner_name: string | null;
  my_logo_url: string | null;
  // ESPN-style current streak ("W2", "L1") — null before a first
  // decided game. Same results the record counts.
  my_result_streak: string | null;
  // Starters whose NFL game hasn't kicked off / is in progress.
  my_yet_to_play: number;
  my_in_play: number;
  my_score: number | null;
  // Live (moves during games); the *_pregame_ totals are fixed.
  my_projected_total: number;
  my_pregame_projected_total: number;
  opponent_team_id: number;
  opponent_team_name: string;
  // This week's Standings-style #N power-rank badge for the opponent —
  // null until that team has at least one ranked week (see
  // app/domain/weekly_team_stats.py).
  opponent_power_rank: number | null;
  opponent_owner_name: string | null;
  opponent_logo_url: string | null;
  opponent_record: string | null;
  opponent_result_streak: string | null;
  opponent_yet_to_play: number;
  opponent_in_play: number;
  opponent_score: number | null;
  opponent_projected_total: number;
  opponent_pregame_projected_total: number;
  // Our own estimate from real inputs (current score + season
  // projections + league scoring volatility) — ESPN's API doesn't
  // expose a win-probability field, confirmed directly against their
  // raw responses. Null until the matchup has real scores to work with.
  // In a playoff game spanning weeks it's the game's chance to advance.
  win_probability: number | null;
  week_win_probability?: number | null;
  // A playoff game spanning weeks (backend app/domain/playoff_game.py).
  playoff_game?: PlayoffGame | null;
};

// One playoff game across all of its weeks, from your side.
export type PlayoffGame = {
  label: string;
  leg: number | null;
  legs: number;
  weeks: number[];
  weeks_after: number;
  my_prior: number;
  opponent_prior: number;
  my_total: number;
  opponent_total: number;
  my_projected_total: number;
  opponent_projected_total: number;
  win_probability: number;
};

// The same game on the matchup pages, from the home side.
export type MatchupPlayoffGame = {
  label: string;
  leg: number | null;
  legs: number;
  weeks: number[];
  weeks_after: number;
  home_prior: number;
  away_prior: number;
  home_total: number;
  away_total: number;
  home_projected_total: number;
  away_projected_total: number;
};

export type YourWeekDraft = {
  // Real ISO 8601 with offset, or null until the commissioner sets it
  // (PUT /draft/schedule — DraftSetupPanel.tsx) — format client-side
  // in the visitor's own local time, same convention as game times.
  scheduled_start: string | null;
  status: "not_started" | "in_progress" | "paused" | "complete";
};

export type YourWeek = {
  season: number;
  week: number | null;
  team_id: number;
  team_name: string;
  // This team's own current power rank — null until it has at least
  // one ranked week.
  power_rank: number | null;
  matchup: YourWeekMatchup | null;
  // Null only when no draft_config exists yet at all for the season
  // (setup hasn't happened) — once it does, draft is always present,
  // scheduled_start may still be null within it.
  draft: YourWeekDraft | null;
};

// Session-aware — only meaningful server-side, where the incoming
// request's own session cookie can be forwarded. Returns null rather
// than throwing for "not signed in" / "no team this season", both of
// which are normal, expected states for a homepage that has to render
// for logged-out visitors too.
export async function getMyWeek(sessionCookie: string | undefined): Promise<YourWeek | null> {
  if (!sessionCookie) return null;
  const res = await fetch(`${API_BASE_URL}/me/week`, {
    cache: "no-store",
    headers: { Cookie: `session=${sessionCookie}` },
  });
  if (!res.ok) return null;
  return res.json();
}

export type NflGame = {
  id: string;
  name: string;
  home_team: string | null;
  home_score: string | null;
  away_team: string | null;
  away_score: string | null;
  state: "pre" | "in" | "post" | null;
  status_detail: string | null;
  completed: boolean;
  // Real ISO8601 kickoff time (app/providers/nfl_scoreboard.py) — used
  // for the pre-kickoff ticker countdown (buildKickoffCountdownItem)
  // rather than parsing status_detail's human string.
  date: string | null;
  // TV network(s) carrying the game ("CBS", "ESPN/ABC", "Prime Video"),
  // from ESPN's own broadcasts list — null until ESPN lists one.
  broadcast: string | null;
  // The real NFL week this game belongs to.
  week: number | null;
  // ESPN's forecast for a game not yet played, and whether it's a dome.
  // Kickoff wind from Open-Meteo (backend/app/providers/game_wind.py),
  // outdoor games in the next week only: mph, and the compass degrees
  // it blows from.
  weather?: { condition: string | null; temperature: number | null; wind_mph?: number | null; wind_gust_mph?: number | null; wind_dir?: number | null } | null;
  indoor?: boolean;
};

export async function getNflScoreboard(): Promise<NflGame[]> {
  try {
    const { games } = await get<{ games: NflGame[] }>("/nfl/scoreboard");
    return games;
  } catch {
    // ESPN's public scoreboard is unauthenticated, external, and not
    // load-bearing for the rest of the homepage — never let it break
    // the page if it's briefly unreachable.
    return [];
  }
}

// Real Game Day detection: true iff a real NFL game is in progress
// right now, per ESPN's own live status for each game. Derived locally
// from the same scoreboard data every caller already fetches via
// getNflScoreboard() (buildNflTickerItems, below) instead of a second
// backend round trip — every call site needed both together anyway, so
// a separate GET /game-day fetch was just doubling the real ESPN calls
// per page load for no benefit. Same logic as the backend's own
// is_nfl_game_live (app/providers/nfl_scoreboard.py), which the
// live-sync scheduler and this endpoint's callers both rely on staying
// in agreement — this replaced a day-of-week/hour heuristic (see
// TODO.md, Aug 19 2026) that could miss a real game outside its fixed
// windows or false-positive on an empty evening inside them.
export function isNflGameLive(nflGames: NflGame[]): boolean {
  return nflGames.some((g) => g.state === "in");
}

// One ticker entry, rendered as a run of same-line text segments —
// most segments are plain (no color), but a team abbreviation segment
// carries that team's real color (nfl-teams.ts's NFL_TEAM_COLORS), so
// LiveTicker.tsx can render it in place without re-parsing the string.
export type TickerSegment = { text: string; color?: string };
// href is optional — set by AppTickerBar.tsx when a live NFL game also
// has a Gamecast available for it (see lib/gamecastApi.ts), so that
// one item becomes a real link instead of plain text. Every other
// ticker item (awards/rivalries blurbs, games with no Gamecast yet)
// leaves this unset and renders exactly as before.
export type TickerItem = { key: string; segments: TickerSegment[]; href?: string };

function teamSegment(abbr: string): TickerSegment {
  const color = nflTeamColor(abbr);
  return color ? { text: abbr, color } : { text: abbr };
}

// Shared by the persistent site-wide ticker (layout.tsx), the signed-out
// gate's own ticker (OpeningExperience.tsx via page.tsx), and the
// homepage dashboard's richer ticker — the exact same real NFL data
// everywhere, just without the league-specific items (awards/rivalries/
// standings) that only make sense in the homepage's own context.
export function buildNflTickerItems(nflGames: NflGame[]): TickerItem[] {
  // Every game currently on the scoreboard, not a truncated slice — a
  // real week's slate is ~16 games and the ticker scrolls continuously,
  // so there's no real reason to hide the back half of it. Game Day
  // still matters for scroll *speed* (LiveTicker's fast prop, driven by
  // isGameDay at the call site), just not for how many games show up.
  const items: TickerItem[] = [];
  for (const g of nflGames) {
    if (!g.home_team || !g.away_team) continue;
    if (g.state === "in") {
      items.push({
        key: g.id,
        segments: [
          teamSegment(g.away_team),
          { text: ` ${g.away_score} — ` },
          teamSegment(g.home_team),
          { text: ` ${g.home_score} (${g.status_detail ?? "Live"})` },
        ],
      });
    } else if (g.state === "post") {
      items.push({
        key: g.id,
        segments: [
          teamSegment(g.away_team),
          { text: ` ${g.away_score} — ` },
          teamSegment(g.home_team),
          { text: ` ${g.home_score} Final` },
        ],
      });
    } else {
      items.push({
        key: g.id,
        segments: [
          teamSegment(g.away_team),
          { text: " @ " },
          teamSegment(g.home_team),
          { text: ` — ${g.status_detail ?? "Upcoming"}` },
        ],
      });
    }
  }
  return items;
}

// ---- League scores + top-scorer ticker (the "second ticker") -------------

export type LeagueTickerTopScorer = { player_name: string; points_scored: number };

export type LeagueTickerItem = {
  matchup_id: number;
  home_team_name: string;
  home_score: number | null;
  home_top_scorer: LeagueTickerTopScorer | null;
  away_team_name: string;
  away_score: number | null;
  away_top_scorer: LeagueTickerTopScorer | null;
};

// Deliberately its own lightweight endpoint (app/domain/league_ticker.py)
// rather than reusing getWeekMatchupContext — that call also computes
// streaks/head-to-head/rivalry data this ticker never needs, and this
// renders on every app page (AppTickerBar.tsx), not just the ones
// already paying for the heavier call.
export async function getWeekLeagueTicker(
  season: number,
  week: number,
  sessionCookie: string | undefined
): Promise<{ items: LeagueTickerItem[] }> {
  try {
    return await getServer<{ items: LeagueTickerItem[] }>(`/seasons/${season}/weeks/${week}/ticker`, sessionCookie);
  } catch {
    return { items: [] };
  }
}

function leagueTickerSideText(teamName: string, score: number | null, top: LeagueTickerTopScorer | null): string {
  const scoreText = score !== null ? score.toFixed(1) : "—";
  const topText = top ? ` (⭐ ${top.player_name} ${top.points_scored.toFixed(1)})` : "";
  return `${teamName} ${scoreText}${topText}`;
}

// Each owner's own top scorer shown on their own side of the matchup —
// not just whichever of the two scored higher — so a blowout's losing
// side still gets credit for its own best performer.
export function buildLeagueTickerItems(data: { items: LeagueTickerItem[] }): TickerItem[] {
  return data.items.map((m) => ({
    key: `league-${m.matchup_id}`,
    segments: [
      {
        text: `${leagueTickerSideText(m.home_team_name, m.home_score, m.home_top_scorer)} vs ${leagueTickerSideText(m.away_team_name, m.away_score, m.away_top_scorer)}`,
      },
    ],
  }));
}

// "in 2 days", "in 5h 12m", "in 40 minutes" — a duration, not a
// wall-clock time, so unlike formatGameTime this is safe to compute
// server-side (AppTickerBar.tsx is a server component): it doesn't
// depend on the visitor's local timezone the way an absolute clock
// reading does, so there's no hydration-mismatch risk to gate behind a
// mounted flag.
// What a failed request says when the server sent no message of its own:
// a server error reads as ours, not as "Request failed (500)" (2026-10-27).
export function requestFailed(status: number): string {
  return status >= 500 ? "Something went wrong on our end. Try again in a minute." : `Request failed (${status})`;
}

export function formatCountdown(targetIso: string): string {
  const diffMs = new Date(targetIso).getTime() - Date.now();
  if (diffMs <= 0) return "now";
  const days = Math.floor(diffMs / 86_400_000);
  const hours = Math.floor((diffMs % 86_400_000) / 3_600_000);
  if (days >= 1) return `in ${days} day${days > 1 ? "s" : ""}${hours > 0 ? ` ${hours}h` : ""}`;
  const minutes = Math.floor((diffMs % 3_600_000) / 60_000);
  if (hours >= 1) return `in ${hours}h ${minutes}m`;
  return `in ${minutes} minute${minutes === 1 ? "" : "s"}`;
}

// The league ticker's real fallback for a live game week where no
// matchup has actually started yet — real, non-zero scores were the
// only thing that used to make this ticker render at all
// (get_week_ticker_data intentionally omits an all-0-0 week), which
// left it silently blank for the entire pre-kickoff stretch of a real
// game week rather than reading as "the league is live, kickoff is
// coming" (2026-09 reported). Sourced from the real NFL scoreboard
// (already fetched for the top ticker strip), not the fantasy
// matchups themselves — this is "when does real football start,"
// independent of whether this league's own scores have moved yet.
export function buildKickoffCountdownItem(nflGames: NflGame[], week: number): TickerItem | null {
  const upcoming = [...nflGames]
    .filter((g): g is NflGame & { date: string } => g.state === "pre" && g.date !== null)
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())[0];
  if (!upcoming) return null;
  return {
    key: "kickoff-countdown",
    segments: [{ text: `Week ${week} kicks off ${formatCountdown(upcoming.date)}` }],
  };
}

export type ChugLeaderboardRow = {
  owner_id: number;
  owner_name: string;
  owed: number;
  completed: number;
  avg_grade: number | null;
  // Every real chug this owner has ever posted, uncapped by what was
  // ever owed — see app/domain/chug_standing.py's module docstring.
  lifetime_completed: number;
  // Jeffrey's Rule's real running balance for the active season only
  // (always 0 when viewing a past season) — see chug_standing.
  outstanding_owed: number;
  fined_owed: number;
  fine_amount: number;
  // Active-season MNF settlements that doubled this owner's balance and
  // haven't been waived — what a commissioner can still reverse.
  doubled_weeks: { week: number; owed_before: number; owed_after: number }[];
};

export type ChugLeaderboard = {
  season: number | null;
  leaderboard: ChugLeaderboardRow[];
};

// Seasons that actually have a chug_debts row — a subset of listSeasons(),
// since not every league season has roster data to compute the rule
// against (e.g. a season that hasn't started yet).
export function getChugSeasons(sessionCookie: string | undefined) {
  return getServer<{ seasons: Season[] }>("/chug/seasons", sessionCookie);
}

// season omitted -> all-time (summed across every season), matching the
// Discord bot's /chug_leaderboard default view.
export function getChugLeaderboard(sessionCookie: string | undefined, season?: number) {
  return getServer<ChugLeaderboard>(
    season !== undefined ? `/chug/leaderboard?season=${season}` : "/chug/leaderboard",
    sessionCookie
  );
}

export type ChugDeadline = {
  // Null until at least one real chug has actually been assigned this
  // season (backend/app/routers/chug.py checks chug_debts directly) —
  // Week 1 hasn't finished yet the first few days of every season, so
  // there's nothing to count down to and nothing owed by anyone,
  // regardless of what the calendar's next Monday happens to be.
  deadline: string | null;
  is_past: boolean;
  // The signed-in owner's own balance, for the card's "You owe" line.
  mine?: {
    outstanding_owed: number;
    fined_owed: number;
    fine_amount: number;
    consecutive_missed_weeks: number;
  } | null;
};

// GET /chug/ledger (backend app/domain/chug_ledger.py) — the history
// behind each owner's balance, oldest first.
export type ChugLedgerEvent =
  | { kind: "earned"; week: number; chugs: number; change: number; balance: number; reasons: { player_name: string; position: string | null; points: number }[] }
  | { kind: "doubled" | "fined" | "waived"; week: number; owed_before: number; owed_after: number; change: number; balance: number; fine_amount?: number }
  | { kind: "chug"; at: string; score: number | null; change: number; balance: number }
  // A chug a commissioner marked paid ($10 each, or done in person), or a
  // fine they cleared. `at` is null for one from before payments were logged.
  | { kind: "paid" | "fine_paid"; at: string | null; amount: number; dollars: number; change: number; balance: number }
  // A commissioner/admin fix to the balance (+ added, − removed), with its note.
  | { kind: "correction"; at: string; amount: number; note: string | null; change: number; balance: number }
  | { kind: "adjustment"; change: number; balance: number };

export function getChugLedger(sessionCookie: string | undefined, season?: number) {
  return getServer<{ season: number; owners: Record<string, ChugLedgerEvent[]> }>(
    season !== undefined ? `/chug/ledger?season=${season}` : "/chug/ledger",
    sessionCookie
  );
}

// Jeffrey's Rule's real deadline — the current week's actual Monday
// Night Football kickoff (backend/app/domain/chug_deadline.py), not a
// guessed fixed time. Powers the homepage's Chug Countdown card, which
// takes over the Draft Countdown's slot once the draft is done.
export function getChugDeadline(sessionCookie: string | undefined) {
  return getServer<ChugDeadline>("/chug/deadline", sessionCookie);
}

export type ChugFeedEntry = {
  id: number;
  owner_id: number;
  owner_name: string;
  week: number | null;
  final_score: number;
  // The chug's time, and whether it beat the league record: "pending"
  // until the commissioner confirms or fixes it (backend app/domain/
  // chug_record.py), then "confirmed" or "rejected"; null otherwise.
  seconds?: number | null;
  record_review?: "pending" | "confirmed" | "rejected" | null;
  created_at: string;
  has_video: boolean;
  // Short AI trash-talk take on this chug (backend app/domain/
  // chug_roast.py) — null for older chugs or if generation failed.
  roast: string | null;
  // The content-based hype grade's breakdown (backend app/domain/
  // chug_hype.py); null on older chugs and any that couldn't be graded.
  hype_detail?: { self_roast: number; comedy: number; commitment: number; verdict: string | null; quote: string | null } | null;
  // Who cheered it (oldest first), whether you did, and whether it's
  // your own chug (no Cheers button on your own).
  cheers?: { owner_id: number; name: string }[];
  cheered?: boolean;
  mine?: boolean;
};

// Individual graded chugs, newest first — distinct from
// getChugLeaderboard's per-owner season totals. season omitted -> every
// season (matches getChugLeaderboard's own all-time default).
export function getChugFeed(sessionCookie: string | undefined, season?: number) {
  return getServer<{ chugs: ChugFeedEntry[] }>(
    season !== undefined ? `/chug/feed?season=${season}` : "/chug/feed",
    sessionCookie
  );
}

// League Activity — trades, waiver pickups, and free-agent adds/drops,
// merged server-side (app/domain/league_activity.py) into one
// reverse-chronological feed. Two shapes share one union rather than a
// generic "label + description" flattening: a roster move's real shape
// (one team, an optional added player, an optional dropped player) is
// different enough from a trade's (two teams, N assets moving between
// them) that flattening both into the same fields either loses
// information or forces awkward optionals everywhere they're rendered.
export type LeagueActivityRosterItem = {
  kind: "roster";
  timestamp: string;
  team_name: string;
  owner_id: number;
  owner_name: string;
  // "sync": a move made on ESPN/Sleeper, picked up by the mirror copy.
  source: "free_agent" | "waiver" | "commissioner" | "sync";
  added_player_name: string | null;
  added_position: string | null;
  dropped_player_name: string | null;
  dropped_position: string | null;
};

export type LeagueActivityTradeItem = {
  kind: "trade";
  timestamp: string;
  proposing_team_name: string;
  proposing_owner_id: number;
  proposing_owner_name: string;
  receiving_team_name: string;
  receiving_owner_id: number;
  receiving_owner_name: string;
  assets: { player_name: string; position: string; to_team_id: number }[];
};

export type LeagueActivityItem = LeagueActivityRosterItem | LeagueActivityTradeItem;

export function getLeagueActivity(season: number, sessionCookie: string | undefined, limit?: number) {
  const qs = limit !== undefined ? `?limit=${limit}` : "";
  return getServer<{ items: LeagueActivityItem[] }>(`/seasons/${season}/activity${qs}`, sessionCookie);
}

// Fetched client-side, on demand (only once a viewer actually opens a
// chug's video), through the /api/backend proxy so the browser's own
// session cookie rides along — see ChugFeed.tsx. The URL this returns
// points straight at the bucket (not this app), is short-lived, and is
// itself gated server-side on real league membership; the frontend
// only needs to fetch it once per playback, not on every page load.
export async function toggleChugCheers(chugId: number): Promise<{ cheered: boolean; cheers: { owner_id: number; name: string }[] }> {
  const res = await fetch(`/api/backend/chug/${chugId}/cheers`, { method: "POST" });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Couldn't cheers (${res.status})`);
  }
  return res.json();
}

export async function getChugVideoUrl(chugId: number): Promise<{ url: string; expires_in: number }> {
  const res = await fetch(`/api/backend/chug/${chugId}/video`, { cache: "no-store" });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Couldn't load video (${res.status})`);
  }
  return res.json();
}

// Commissioner-only — marks a real-life chug fine as paid, clearing it
// off the owed total. amount omitted clears the entire fine.
export async function clearChugFine(ownerId: number, amount?: number): Promise<{ cleared: number }> {
  const qs = amount !== undefined ? `?amount=${amount}` : "";
  const res = await fetch(`/api/backend/chug/standing/${ownerId}/clear-fine${qs}`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`Failed to clear fine: ${res.status}`);
  return res.json();
}

// Commissioner-only — marks owed chugs as done off-app (in person, no
// video kept). Returns how many were actually applied (never more than owed).
export async function recordChugPayment(ownerId: number, amount = 1): Promise<{ applied: number }> {
  const res = await fetch(`/api/backend/chug/standing/${ownerId}/record-payment?amount=${amount}`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`Failed to record payment: ${res.status}`);
  return res.json();
}

// Commissioner/admin-only — a straight fix to an owner's chug balance
// (+ adds chugs, − removes them), recorded in the chug history as a
// "Correction" with its note, apart from a real payment ("Paid").
export async function correctChugBalance(ownerId: number, amount: number, note: string | null): Promise<{ applied: number }> {
  const res = await fetch(`/api/backend/chug/standing/${ownerId}/correction`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amount, note }),
  });
  if (!res.ok) throw new Error(`Failed to save correction: ${res.status}`);
  return res.json();
}

// Commissioner-only — reverses one week's MNF doubling for an owner whose
// chug really was done in time but didn't get credited.
export async function waiveChugDoubling(ownerId: number, week: number): Promise<{ waived: number }> {
  const res = await fetch(`/api/backend/chug/standing/${ownerId}/waive-doubling?week=${week}`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`Failed to waive doubling: ${res.status}`);
  return res.json();
}

// Commissioner: confirm a chug's time (no seconds) or fix it with the
// real one read off the video; re-scores it and settles the record.
export async function reviewChugRecord(
  chugId: number,
  seconds?: number,
): Promise<{ id: number; seconds: number; final_score: number; record_review: "confirmed" | "rejected" }> {
  const res = await fetch(`/api/backend/chug/${chugId}/record-review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(seconds === undefined ? {} : { seconds }),
  });
  if (!res.ok) throw new Error(`Failed to review chug: ${res.status}`);
  return res.json();
}

export type Me = {
  user_id: number;
  owner_id: number;
  display_name: string | null;
  is_commissioner: boolean;
  // League #1's commissioner specifically, not "commissioner of
  // whichever league is currently active" (that's is_commissioner
  // above) — the same require_commissioner_of(DEFAULT_LEAGUE_ID) gate
  // /admin/* itself enforces. Drives AccountMenu.tsx's Admin link.
  is_site_owner: boolean;
  active_league_id: number | null;
  // How many leagues this account is in. Optional only so an older
  // backend without the field still type-checks — read it through
  // opensOnLeaguePicker below.
  league_count?: number;
  // The active league's format (2026-10); null with no active league.
  league_format?: LeagueFormat | null;
};

/** Whether a fresh launch opens on the league picker after the intro:
 * only when there's a real choice to make — no league yet (Join/Create)
 * or two or more (pick one). With exactly one, the intro goes straight
 * to that league's Home. */
export function opensOnLeaguePicker(me: Pick<Me, "league_count">): boolean {
  return me.league_count !== 1;
}

// Server-side counterpart to AuthStatus's client-side /auth/me fetch —
// used by pages that need to know who's signed in during SSR (e.g. to
// tell the chat room which messages are "mine").
// The chug rule's name where a league hasn't named its own (2026-10-28);
// a commissioner can rename it in Commissioner Tools.
export const DEFAULT_CHUG_RULE_NAME = "The Weekend Rule";

// What the signed-in member's active league calls its chug rule.
export async function getChugRuleNameServer(sessionCookie: string | undefined): Promise<string> {
  const body = await getServerOrNull<{ leagues: { id: number; chug_rule_name?: string | null }[]; active_league_id: number | null }>(
    "/leagues/mine",
    sessionCookie,
  );
  const active = body?.leagues.find((l) => l.id === body.active_league_id);
  return active?.chug_rule_name || DEFAULT_CHUG_RULE_NAME;
}

// Whether the active league has the chug house rule on (History only
// shows the Chug leaderboard then, the same as the app).
export async function getChugEnabledServer(sessionCookie: string | undefined): Promise<boolean> {
  const body = await getServerOrNull<{ leagues: { id: number; chug_enabled?: boolean }[]; active_league_id: number | null }>(
    "/leagues/mine",
    sessionCookie,
  );
  return Boolean(body?.leagues.find((l) => l.id === body.active_league_id)?.chug_enabled);
}

export async function getMe(sessionCookie: string | undefined): Promise<Me | null> {
  if (!sessionCookie) return null;
  const res = await fetch(`${API_BASE_URL}/auth/me`, {
    cache: "no-store",
    headers: { Cookie: `session=${sessionCookie}` },
  });
  if (!res.ok) return null;
  return res.json();
}

// Client-side only (a real user action from a button click, not
// something SSR ever needs) — routes through /api/backend the same
// way every other client-initiated write in this app does, so the
// browser's own cookie rides along without an explicit header.
// Throws with the backend's own detail message on failure — deletion
// is blocked (409) if this account created a league or is a league's
// only commissioner (see auth.py's delete_my_account), and
// AccountSection.tsx surfaces that message directly rather than a
// generic error.
export async function deleteAccount(): Promise<void> {
  const res = await fetch("/api/backend/auth/me", { method: "DELETE" });
  if (!res.ok) {
    let detail = `Delete failed: ${res.status}`;
    try {
      const body = await res.json();
      if (body?.detail) detail = body.detail;
    } catch {
      // Non-JSON error body — fall back to the generic message above.
    }
    throw new Error(detail);
  }
}

export type MySettings = {
  display_name: string;
  display_name_is_custom: boolean;
  chat_color: string | null;
  logo_url: string | null;
  discord_username: string | null;
  // An account can have more than one of these truthy at once — Google
  // sign-in links onto an existing email account by matching email
  // (see get_or_create_user_for_google) — so AccountSection.tsx reports
  // every real one, not a single assumed "how you sign in" method.
  // has_discord can be true with discord_username still null — Discord
  // OAuth doesn't reliably return a username scope.
  email: string | null;
  has_discord: boolean;
  has_google: boolean;
  has_password: boolean;
  // Both null when the signed-in owner has no team row for the active
  // season yet (e.g. before this season's ESPN sync has run).
  team_name: string | null;
  team_name_is_custom: boolean | null;
};

export async function getMySettings(sessionCookie: string | undefined): Promise<MySettings | null> {
  if (!sessionCookie) return null;
  const res = await fetch(`${API_BASE_URL}/settings/me`, {
    cache: "no-store",
    headers: { Cookie: `session=${sessionCookie}` },
  });
  if (!res.ok) return null;
  return res.json();
}

// Server-side counterpart to getPreferences() below — same direct-to-
// backend-with-explicit-cookie pattern as getMySettings/getMe, for
// server components (like (home)/page.tsx) that need the owner's
// preferences during SSR and can't use the client-only /api/backend
// proxy getPreferences() relies on.
// The layout is fixed for everyone (2026-10-20): the hamburger nav
// (beta_layout), the default design, and the standard nav order. The
// only looks left to pick are Calm/Cosmic and the colors, so any older
// saved choice is overridden here, where every page reads preferences.
function withFixedLayout(prefs: OwnerPreferences): OwnerPreferences {
  return { ...prefs, beta_layout: true, design_direction: "default", bottom_nav_order: null };
}

export async function getMyPreferences(sessionCookie: string | undefined): Promise<OwnerPreferences | null> {
  if (!sessionCookie) return null;
  const res = await fetch(`${API_BASE_URL}/settings/preferences`, {
    cache: "no-store",
    headers: { Cookie: `session=${sessionCookie}` },
  });
  if (!res.ok) return null;
  return withFixedLayout(await res.json());
}

async function _settingsRequest(path: string, method: string, body?: object): Promise<void> {
  const res = await fetch(`/api/backend/settings${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? requestFailed(res.status));
  }
}

export function updateDisplayName(displayName: string): Promise<void> {
  return _settingsRequest("/display-name", "PUT", { display_name: displayName });
}

export function resetDisplayName(): Promise<void> {
  return _settingsRequest("/display-name/reset", "POST");
}

export function updateChatColor(chatColor: string | null): Promise<void> {
  return _settingsRequest("/chat-color", "PUT", { chat_color: chatColor });
}

// logoUrl is a URL the caller already uploaded straight to Blob storage
// (LogoUploadCropper.tsx) — this only ever persists that URL, same
// division of labor as the chat image-attachment flow. null removes it.
export function updateLogo(logoUrl: string | null): Promise<void> {
  return _settingsRequest("/logo", "PUT", { logo_url: logoUrl });
}

// Your player-card photo in the active league (Settings > Player Card
// Photo, 2026-10-31): each league keeps its own, in the backend's
// private bucket (POST/DELETE /owners/{id}/card-photo, the same calls
// the app's Cards screen makes). The photo is resized in the browser
// first, so it fits through the /api/backend proxy.
export async function getMyCardPhotoClient(): Promise<{ ownerId: number; photoUrl: string | null } | null> {
  const meRes = await fetch("/api/backend/auth/me", { cache: "no-store" });
  if (!meRes.ok) return null;
  const me = (await meRes.json()) as Me;
  if (me.owner_id == null) return null;
  const res = await fetch("/api/backend/owners", { cache: "no-store" });
  if (!res.ok) return { ownerId: me.owner_id, photoUrl: null };
  const { owners } = (await res.json()) as { owners: Owner[] };
  return { ownerId: me.owner_id, photoUrl: owners.find((o) => o.owner_id === me.owner_id)?.photo_url ?? null };
}

export async function uploadCardPhotoClient(ownerId: number, photo: Blob): Promise<void> {
  const form = new FormData();
  form.append("photo", photo, "card.jpg");
  const res = await fetch(`/api/backend/owners/${ownerId}/card-photo`, { method: "POST", body: form });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Upload failed (${res.status})`);
  }
}

export async function deleteCardPhotoClient(ownerId: number): Promise<void> {
  const res = await fetch(`/api/backend/owners/${ownerId}/card-photo`, { method: "DELETE" });
  if (!res.ok) throw new Error(`Couldn't remove the photo (${res.status})`);
}

// Renames the signed-in owner's team for the current season only —
// updates our own database immediately everywhere the app shows a team
// name (standings, league, rosters...). Does NOT push the new name to
// ESPN's own copy — that's a separate, not-yet-built sync (see
// ESPN_LINEUP_WRITE.md for why a team-rename write needs its own real
// captured request before it can be built safely).
export function updateTeamName(teamName: string): Promise<void> {
  return _settingsRequest("/team-name", "PUT", { team_name: teamName });
}

export function resetTeamName(): Promise<void> {
  return _settingsRequest("/team-name/reset", "POST");
}

// ---- Notification / chat / appearance preferences (Settings > Notifications,
// Settings > Chat, Settings > Appearance) — one owner_preferences row per
// owner, see backend/app/queries/owner_preferences.py for the real shape
// and defaults these mirror. quiet_hours_start/end round-trip as
// "HH:MM:SS" (backend's datetime.time serialization) — callers that feed
// them into a native <input type="time"> should slice to "HH:MM".

export type SundayMode = "full_send" | "game_day" | "leave_me_alone";

export type OwnerPreferences = {
  notify_direct_messages: boolean;
  notify_league_chat: boolean;
  notify_mentions: boolean;
  notify_replies: boolean;
  sunday_mode: SundayMode | null;
  quiet_hours_enabled: boolean;
  quiet_hours_start: string;
  quiet_hours_end: string;
  // IANA zone quiet hours are read in (e.g. "America/Chicago"), synced
  // from the device by NotificationsSection. null = the league's home
  // zone, America/Chicago.
  timezone: string | null;
  read_receipts_enabled: boolean;
  typing_indicators_enabled: boolean;
  message_previews_enabled: boolean;
  mention_highlighting_enabled: boolean;
  neon_intensity: "subtle" | "standard" | "high";
  reduced_motion: boolean;
  accent_color: string | null;
  // Two independent personal colors layered on top of accent_color
  // (2026-09): your_week_color tints only the Home page's "Your Week"
  // hero card; border_glow_color is the moving neon ring on every card
  // and countdown tile. Both fall back to accent_color, then the app
  // default, when null — see globals.css's --your-week-color/
  // --ring-color fallback chains.
  your_week_color: string | null;
  border_glow_color: string | null;
  // The breathing honeycomb background behind every page
  // (CinematicHoneycombBackground.tsx). A hex color, "off" to hide it,
  // or null for the app default (crimson).
  honeycomb_color: string | null;
  // Settings > Appearance > Look — "calm" (today's shipped near-black,
  // flat-panel palette) or "cosmic" (starfield/nebula background,
  // brighter mint-green default accent). Not a light/dark mode switch;
  // the app stays dark either way.
  theme: "calm" | "cosmic" | "midnight" | "graphite" | "ember" | "gridiron" | "ownersbox";
  // Settings > Labs > "Try the new look" — opts into the redesigned
  // nav (Home/League/Matchup/Chat/More) and page layouts. Orthogonal
  // to theme above (palette vs. structure) — see
  // Documentation/UX/06_Implementation_Roadmap.md section 0.
  beta_layout: boolean;
  // Settings > Labs > "Design Direction" — an opt-in full palette +
  // typography swap, independent of beta_layout above (that gates
  // structure/nav; this gates color+type only). "default" is today's
  // shipped look; "broadcast"/"stadium" are the two directions from
  // the /design-exploration mockups.
  design_direction: "default" | "broadcast" | "stadium";
  // JSON-encoded array of the 5 mobile bottom-nav destination keys
  // (BottomNav.tsx), in the owner's chosen order — null means "use
  // MOBILE_NAV_ORDER" (lib/navDestinations.ts).
  bottom_nav_order: string | null;
  // JSON-encoded array of the homepage's 6 reorderable card keys (see
  // HomeCardDeck.tsx and DEFAULT_HOME_CARD_ORDER) — null means "use the
  // default order". Brought back 2026-09-04 (reorder-only this time —
  // no hide/show, no resize) after being fully removed 2026-08-31; the
  // backend/DB column was deliberately left alone the whole time for
  // exactly this. home_hidden_cards and home_desktop_layout still exist
  // in the DB from that same original feature but nothing writes them
  // now — this pass is reorder-only.
  home_card_order: string | null;
  // Reflects whether the owner has at least one active push
  // subscription — set by the backend from POST /push/subscribe and
  // /push/unsubscribe (app/routers/push.py), never written directly
  // through updatePreferences (see that endpoint's own comment).
  push_enabled: boolean;
  notify_game_alerts: boolean;
  notify_my_players: boolean;
  notify_red_zone: boolean;
  notify_injuries: boolean;
  notify_player_news: boolean;
  notify_fantasy_team: boolean;
  notify_league: boolean;
  notify_watch_parties: boolean;
  notify_trades: boolean;
  notify_survivor: boolean;
  notify_friends: boolean;
  notify_draft: boolean;
  // Consent for a not-yet-built feature (AI learning to shit-talk from
  // real chat messages) — opt-OUT model, so ai_training_opt_out
  // defaults to false (opted in). ai_training_notice_seen tracks
  // whether the one-time warning shown before this owner's first-ever
  // chat send (MessageComposer.tsx) has actually been shown yet.
  ai_training_opt_out: boolean;
  ai_training_notice_seen: boolean;
  // Settings > Bets — off hides My Bets and the Gamecast's Your Bets card.
  bet_tracking_enabled: boolean;
};

async function _preferencesRequest(path: string, method: string, body?: object): Promise<OwnerPreferences> {
  const res = await fetch(`/api/backend/settings/preferences${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? requestFailed(res.status));
  }
  return withFixedLayout(await res.json());
}

export function getPreferences(): Promise<OwnerPreferences> {
  return _preferencesRequest("", "GET");
}

export function updatePreferences(patch: Partial<OwnerPreferences>): Promise<OwnerPreferences> {
  return _preferencesRequest("", "PUT", patch);
}

export function applySundayMode(preset: SundayMode): Promise<OwnerPreferences> {
  return _preferencesRequest("/sunday-mode", "POST", { preset });
}

// HomeCardDeck's reorder UI — a thin JSON-encoding wrapper.
export function updateHomeCardOrder(order: string[]): Promise<OwnerPreferences> {
  return updatePreferences({ home_card_order: JSON.stringify(order) });
}

// ---- My Team (backed by our own current_rosters table now, not a live
// ESPN read — see backend/app/domain/lineup_engine.py. player_id is a
// Sleeper player id (string) rather than ESPN's numeric one. Swaps are
// still a preview-then-confirm two-step, but the "confirm" step is now
// a plain DB write, not an ESPN submission.) --------------------------

export type RosterEntry = {
  player_id: string;
  player_name: string;
  lineup_slot: string;
  position: string;
  pro_team: string | null;
  injury_status: string | null;
  // This week's practice report: "Full" / "Limited" / "DNP".
  practice_participation?: string | null;
  acquired_via: string;
  // Taxi squad eligibility (dynasty): first- or second-year players.
  years_exp?: number | null;
  // Only GET /me/team populates these (see api.ts's getMyTeam) — every
  // lineup-move/swap/free-agent response's roster entries leave them
  // null. points is this app's own stored, computed-after-the-fact
  // weekly score (null until the scoring engine has run for the
  // current week, not a live in-game number or a pre-game projection —
  // see backend/app/domain/weekly_stats.py). next_opponent/game_time
  // come from the real NFL scoreboard, cross-referenced by pro_team —
  // both null when the current fantasy week isn't resolvable yet
  // (pre-draft/pre-season) or a scoreboard fetch fails.
  points: number | null;
  // players.projected_avg_points (ESPN's own per-game average) — only
  // present on the plain GET /team read, same as points above.
  points_projected: number | null;
  // Its NFL team is off this week.
  on_bye?: boolean;
  // Live projection + in-game injury, same as RosterPlayer's. Only on
  // GET /team with a resolved week.
  live_projected?: number | null;
  in_game_injury?: InGameInjury;
  next_opponent: string | null;
  game_time: string | null;
  opponent_position_rank: PositionRank;
  // bye_week: this player's real NFL team's bye week this season, from
  // the cached team_bye_weeks table — null until a commissioner runs
  // the bye-week sync. on_offense/is_redzone: only ever true during an
  // actual in-progress game (app/gamecast's already-live game-state
  // cache, joined by pro_team) — never implied otherwise.
  bye_week: number | null;
  on_offense: boolean;
  is_redzone: boolean;
  // True iff this player's real NFL game has already kicked off this
  // week — the server-side lineup lock (backend/app/domain/
  // lineup_engine.py) will reject any move/swap touching them once
  // this is true, whether they're the one being moved or the one a
  // move would bench. Only ever populated on the plain GET /team read
  // for the live current week, same convention as points/next_opponent
  // above; defaults false everywhere else.
  is_locked: boolean;
};

export type MyTeam = {
  team_name: string;
  // The team owner, for the header avatar (2026-10).
  owner_name?: string | null;
  logo_url?: string | null;
  season: number;
  // Which week this roster reflects, and the season's real actual
  // current week — the same value unless a different week was
  // explicitly requested (see getMyTeam's `week` param). is_editable is
  // false whenever they differ: lineup_engine's move/swap/drop
  // endpoints have no week concept at all (they always act on the
  // single live current_rosters row set), so editing while looking at
  // any other week would silently apply to the wrong one — MyTeamApp.tsx
  // must hide every edit affordance whenever this is false.
  week: number | null;
  current_week: number | null;
  is_editable: boolean;
  // Best ball (2026-10): the lineup is set automatically.
  lineup_auto?: boolean;
  roster: RosterEntry[];
  // Per-slot capacity (e.g. RB: 2, WR: 2) from draft_config.roster_slots
  // — null pre-draft, same as roster itself being empty then. Powers
  // the edit-lineup modal's "how many of this slot can I fill"
  // check (MyTeamApp.tsx's editLineupOptions) — a slot can be under-
  // filled right now even with real capacity remaining, so this can't
  // be inferred from who's currently occupying it.
  roster_slots: Record<string, number> | null;
  // At the roster limit: a claim needs a drop (optional for an older backend).
  roster_full?: boolean;
};

export async function getMyTeam(week?: number): Promise<MyTeam> {
  const qs = week !== undefined ? `?week=${week}` : "";
  const res = await fetch(`/api/backend/me/team${qs}`, { cache: "no-store" });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Failed to load team (${res.status})`);
  }
  return res.json();
}

// Server-side counterpart to getMyTeam() — team/page.tsx server-fetches the
// roster (parallel with getMe/getNflScoreboard via Promise.all) and passes
// it as MyTeamApp's initial prop, so the roster renders on first paint
// instead of waiting on the client-only fetch's extra post-hydration round
// trip. Same explicit-cookie pattern as getMe/getMyFreeAgents. Returns null
// on no session or any fetch failure — MyTeamApp falls back to its own
// client-side getMyTeam() fetch in that case, same as before this existed.
export async function getMyTeamServer(sessionCookie: string | undefined): Promise<MyTeam | null> {
  if (!sessionCookie) return null;
  const res = await fetch(`${API_BASE_URL}/me/team`, {
    cache: "no-store",
    headers: { Cookie: `session=${sessionCookie}` },
  });
  if (!res.ok) return null;
  return res.json();
}

export type OwnershipInfo = { percent_owned: number | null; percent_started: number | null };

// A real, multi-second live ESPN call server-side — deliberately a
// separate fetch from getMyTeam() so the roster itself never waits on
// it (see backend/app/routers/me.py's my_team_ownership). Only covers
// players ESPN could actually resolve — Sleeper's own crosswalk covers
// roughly 22% of the draftable pool, so most players are simply absent
// from the returned map, not wrong.
export async function getMyTeamOwnership(): Promise<Record<string, OwnershipInfo>> {
  const res = await fetch(`/api/backend/me/team/ownership`, { cache: "no-store" });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Failed to load ownership (${res.status})`);
  }
  const { ownership } = (await res.json()) as { ownership: Record<string, OwnershipInfo> };
  return ownership;
}

// Server-side counterpart to getMyTeamOwnership() — team/page.tsx server-
// fetches this alongside the roster (parallel via Promise.all) and passes
// it as MyTeamApp's initial prop, so the "% owned" line never has to
// appear after hydration (a real layout shift on every roster row it
// covers — 2026-09 mobile audit finding). Same explicit-cookie pattern as
// getMyTeamServer. Returns null (not {}) on no session or any fetch
// failure — an empty object is also the real, legitimate result when none
// of this roster's players resolve to an ESPN id (see getMyTeamOwnership's
// own comment), so null has to stay a distinct sentinel for "the fetch
// itself didn't happen," letting MyTeamApp tell the two apart and only
// fall back to its own client-side fetch in the second case.
export async function getMyTeamOwnershipServer(
  sessionCookie: string | undefined
): Promise<Record<string, OwnershipInfo> | null> {
  if (!sessionCookie) return null;
  const res = await fetch(`${API_BASE_URL}/me/team/ownership`, {
    cache: "no-store",
    headers: { Cookie: `session=${sessionCookie}` },
  });
  if (!res.ok) return null;
  const { ownership } = (await res.json()) as { ownership: Record<string, OwnershipInfo> };
  return ownership;
}

export type LineupMovePreview = {
  player: RosterEntry;
  from_slot: string;
  to_slot: string;
  displaced_player: RosterEntry | null;
};

export async function previewLineupMove(playerId: string, toSlot: string): Promise<LineupMovePreview> {
  const res = await fetch(`/api/backend/me/team/lineup/preview-move`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sleeper_player_id: playerId, to_slot: toSlot }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Preview failed (${res.status})`);
  }
  return res.json();
}

// Real write — moves a player straight into to_slot, auto-benching
// whoever's currently there if the slot's already full (see
// backend/app/domain/lineup_engine.py's move_player). This is what
// actually gets a freshly-drafted, all-bench roster into a starting
// lineup for the first time — submitLineupSwap below needs an already-
// occupied target row to swap with, which a brand-new roster has none
// of yet.
export async function submitLineupMove(playerId: string, toSlot: string): Promise<LineupMutationResult> {
  const res = await fetch(`/api/backend/me/team/lineup/move`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sleeper_player_id: playerId, to_slot: toSlot }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Move failed (${res.status})`);
  }
  return res.json();
}

export type LineupSwapPreview = { player_a: RosterEntry; player_b: RosterEntry };

export async function previewLineupSwap(playerAId: string, playerBId: string): Promise<LineupSwapPreview> {
  const res = await fetch(`/api/backend/me/team/lineup/preview-swap`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sleeper_player_id_a: playerAId, sleeper_player_id_b: playerBId }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Preview failed (${res.status})`);
  }
  return res.json();
}

export type LineupMutationResult = { roster: RosterEntry[] };

// Real write — a plain current_rosters UPDATE, no external call.
// Always the caller's own team, resolved server-side from the session.
export async function submitLineupSwap(playerAId: string, playerBId: string): Promise<LineupMutationResult> {
  const res = await fetch(`/api/backend/me/team/lineup/swap`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sleeper_player_id_a: playerAId, sleeper_player_id_b: playerBId }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Swap failed (${res.status})`);
  }
  return res.json();
}

// Real write — sends a player back to free agency, no drop target
// (unlike addFreeAgent's roster-full case, this never needs one).
export async function dropPlayer(sleeperPlayerId: string): Promise<LineupMutationResult> {
  const res = await fetch(`/api/backend/me/team/lineup/drop`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sleeper_player_id: sleeperPlayerId }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Drop failed (${res.status})`);
  }
  return res.json();
}

// ---- Free Agents (session-aware, backed by current_rosters and the
// Sleeper-sourced `players` pool — GET/POST /me/team/free-agents*. This
// used to be a two-track situation with a separate, ESPN-sourced,
// preview-only path feeding the public browse page — retired, since
// its ESPN player_id never reliably cross-referenced to a
// sleeper_player_id, so it could never actually complete a real add.
// See backend/app/routers/me.py's module docstring.) ------------------

export type MyFreeAgent = {
  sleeper_player_id: string;
  full_name: string;
  position: string;
  pro_team: string | null;
  // Sleeper's own global fantasy-relevance ranking (lower = more
  // relevant) — a tiebreaker now that the list sorts by projected_points
  // first (see backend's list_free_agents).
  search_rank: number | null;
  injury_status: string | null;
  // players.projected_avg_points (ESPN's own per-game average — see
  // app/domain/player_projections.py) — null for a player ESPN's own
  // index has no match for (a real, known gap for deep bench/retired
  // names, not an error).
  projected_points: number | null;
  // Its NFL team is off this week.
  on_bye?: boolean;
  // This week's already-computed real result (app/domain/weekly_stats.py)
  // — null pre-kickoff, same "-" the reference free-agent browse UI
  // shows before real scores exist.
  score: number | null;
  // Prior week's already-final result — null for week 1 (no prior
  // week) or if that player had no stats that week (e.g. on a bye).
  last_week_score: number | null;
  // Both only present once a season has a cached current week and the
  // real NFL scoreboard fetch succeeds — same as RosterEntry's own
  // next_opponent/game_time (backend/app/routers/me.py's _schedule_lookup).
  next_opponent: string | null;
  game_time: string | null;
  opponent_position_rank: PositionRank;
  // Non-null iff this player is still within this league's real 1-day
  // waiver period (backend/app/domain/waivers.py) — addFreeAgent below
  // will reject them with a 409 until this clears; submitWaiverClaim
  // is the only way to acquire them before then.
  waiver_clears_at: string | null;
  // True iff this player's own NFL game for the current week has
  // already kicked off but nobody's ever actually dropped them, so no
  // real waiver_wire row (waiver_clears_at) exists yet — addFreeAgent
  // still rejects them with a 409 the first time anyone tries (that
  // attempt is what lazily starts their real clock server-side; see
  // ensure_waiver_clock_if_game_locked). Treat the same as
  // waiver_clears_at being set: only a claim can acquire them.
  game_locked: boolean;
  // A search also finds rostered players (2026-10): whose team they're on.
  rostered_team_id?: number | null;
  rostered_team_name?: string | null;
  rostered_owner_name?: string | null;
  is_mine?: boolean;
  // ESPN's "% Rost" and "+/-" across every league in the app (7 days).
  rost_pct?: number | null;
  rost_change?: number | null;
};

// Called server-side (free-agents/page.tsx) with the session cookie
// forwarded explicitly, same pattern as getMe/getMyWeek/getMySettings —
// a server component has no ambient browser cookie jar for a bare
// fetch() to the backend's separate origin to ride along on.
// The Views menu on the Available list and the Roster tab — see backend
// app/domain/player_views.py. "matchup" is each list's own default
// PROJ/SCORE layout and is never fetched from here.
export type PlayerViewKey =
  | "matchup"
  | "proj_2026"
  | "stats_2026"
  | "stats_2025"
  | "scoring"
  | "research"
  | "schedule"
  | "rankings"
  | "ppr_rankings";

export type PlayerViewColumn = {
  key: string;
  label: string;
  format: "int" | "number1" | "number2" | "ordinal" | "ordinal_matchup" | "signed_int" | "text";
  group?: string;
};

export type PlayerViewData = {
  view: PlayerViewKey;
  week: number;
  columns: PlayerViewColumn[];
  rows: Record<string, Record<string, string | number | null>>;
  note?: string;
};

export async function getPlayerView(view: Exclude<PlayerViewKey, "matchup">, playerIds: string[]): Promise<PlayerViewData> {
  return authedGet<PlayerViewData>(
    `/me/team/player-views/${view}?ids=${encodeURIComponent(playerIds.join(","))}`
  );
}

export async function getMyFreeAgents(
  sessionCookie: string | undefined,
  position?: string,
  search?: string
): Promise<MyFreeAgent[]> {
  if (!sessionCookie) return [];
  const params = new URLSearchParams();
  if (position) params.set("position", position);
  if (search) {
    params.set("search", search);
    // A search also finds rostered players, tagged with their team (2026-10).
    params.set("include_rostered", "true");
  }
  const qs = params.toString() ? `?${params}` : "";
  const res = await fetch(`${API_BASE_URL}/me/team/free-agents${qs}`, {
    cache: "no-store",
    headers: { Cookie: `session=${sessionCookie}` },
  });
  if (!res.ok) {
    throw new Error(`GET /me/team/free-agents failed: ${res.status}`);
  }
  const { players } = (await res.json()) as { players: MyFreeAgent[] };
  return players;
}

// Most added / dropped players across every league in the app, or
// across all of Sleeper (backend app/domain/trending.py).
export type TrendingKind = "add" | "drop";
export type TrendingWindow = "24h" | "7d" | "season";
// "auto": our leagues once there's enough to rank, else all of Sleeper.
export type TrendingSource = "app" | "sleeper" | "auto";
export type TrendingPlayer = {
  sleeper_player_id: string;
  full_name: string;
  position: string | null;
  pro_team: string | null;
  injury_status: string | null;
  count: number;
  // App leagues only (null for Sleeper-wide rows).
  adds: number | null;
  drops: number | null;
  leagues: number | null;
  rostered_leagues: number;
  available: boolean;
  headshot_url?: string | null;
};
export type TrendingPlayers = {
  source: TrendingSource;
  kind: TrendingKind;
  window: TrendingWindow;
  leagues_tracked: number;
  players: TrendingPlayer[];
};

export async function getTrendingPlayers(
  sessionCookie: string | undefined,
  opts: { kind: TrendingKind; window: TrendingWindow; source: TrendingSource; position?: string }
): Promise<TrendingPlayers | null> {
  if (!sessionCookie) return null;
  const params = new URLSearchParams({ kind: opts.kind, window: opts.window, source: opts.source });
  if (opts.position) params.set("position", opts.position);
  const res = await fetch(`${API_BASE_URL}/players/trending?${params}`, {
    cache: "no-store",
    headers: { Cookie: `session=${sessionCookie}` },
  });
  if (!res.ok) {
    throw new Error(`GET /players/trending failed: ${res.status}`);
  }
  return (await res.json()) as TrendingPlayers;
}

export type AddFreeAgentResult =
  | { status: "ok"; roster: RosterEntry[]; dropped_player: RosterEntry | null }
  // Your roster is already full — call addFreeAgent again with
  // dropSleeperPlayerId set once the visitor picks who to drop.
  | { status: "roster_full"; detail: string }
  // Either a real waiver_wire row already existed, or (2026-09-13) this
  // player's game just kicked off and this very call lazily started
  // their clock server-side (see ensure_waiver_clock_if_game_locked) —
  // either way, submitWaiverClaim is the only way in now.
  | { status: "on_waivers"; detail: string; clears_at: string | null };

// Real write — a plain current_rosters INSERT (plus a DELETE if
// dropping), no external call. Always the caller's own team, resolved
// server-side from the session.
export async function addFreeAgent(sleeperPlayerId: string, dropSleeperPlayerId?: string): Promise<AddFreeAgentResult> {
  const res = await fetch(`/api/backend/me/team/free-agents/add`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sleeper_player_id: sleeperPlayerId,
      drop_sleeper_player_id: dropSleeperPlayerId ?? null,
    }),
  });

  if (!res.ok) {
    // Read the body once — a Response's stream can only be consumed
    // once, so branching on res.json() twice (409-roster-full, then
    // generic-error) silently swallowed the real detail message on
    // any other 409 (e.g. no draft_config for the season yet), always
    // falling back to a bare "Add failed (409)".
    const data = await res.json().catch(() => null);
    if (res.status === 409 && data?.error === "roster_full") {
      return { status: "roster_full", detail: data.detail as string };
    }
    if (res.status === 409 && data?.error === "on_waivers") {
      return { status: "on_waivers", detail: data.detail as string, clears_at: (data.clears_at as string) ?? null };
    }
    throw new Error(data?.detail ?? `Add failed (${res.status})`);
  }
  const data = (await res.json()) as { roster: RosterEntry[]; dropped_player: RosterEntry | null };
  return { status: "ok", ...data };
}

export type WaiverSettings = { uses_faab: boolean; acquisition_budget: number };

export function getWaiverSettings(): Promise<WaiverSettings> {
  return get<WaiverSettings>("/free-agents/waiver-settings");
}

// ---- Waivers (real, in-app — backend/app/domain/waivers.py). ESPN's
// own "Standard Waivers" rule: priority-order, not FAAB; every
// dropped/locked player clears at the same fixed weekly instant —
// 3:00 AM ET every Wednesday, ESPN's own "main weekly run" — not a
// rolling period from their own drop time; priority resets each week
// to the inverse of standings. A free agent with waiver_clears_at in
// the future needs a claim (below), not the instant addFreeAgent
// above — that endpoint now rejects those with a 409. -------------------

export type WaiverClaimStatus = "pending" | "successful" | "failed" | "cancelled";

export type WaiverClaim = {
  id: number;
  add_sleeper_player_id: string;
  add_player_name: string;
  add_player_position: string | null;
  add_player_pro_team: string | null;
  drop_sleeper_player_id: string | null;
  drop_player_name: string | null;
  status: WaiverClaimStatus;
  failure_reason: string | null;
  created_at: string;
  processed_at: string | null;
  // The team's own rank for a pending claim (1 = first). Pending claims
  // come back first, in this order.
  claim_order: number;
  // When a pending claim's player clears waivers.
  clears_at: string | null;
};

// Real write — files a claim on a player currently on waivers, resolved
// later by the daily/hourly scheduler job once their waiver period
// clears (highest this-week priority wins).
// `bidAmount`: a FAAB bid, for a league that bids on waivers (guillotine).
export async function submitWaiverClaim(addSleeperPlayerId: string, dropSleeperPlayerId?: string, bidAmount?: number): Promise<WaiverClaim> {
  const res = await fetch(`/api/backend/me/team/waivers/claim`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      add_sleeper_player_id: addSleeperPlayerId,
      drop_sleeper_player_id: dropSleeperPlayerId ?? null,
      bid_amount: bidAmount ?? null,
    }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Claim failed (${res.status})`);
  }
  return res.json();
}

// Your claims plus where you sit in this week's waiver order
// ("Priority #4 of 12"). faab: your bidding budget, in a league that
// bids on waivers (guillotine); null otherwise.
export type MyWaiverClaims = {
  claims: WaiverClaim[];
  priority: { rank: number; of: number } | null;
  faab?: { remaining: number; budget: number } | null;
};

export async function listMyWaiverClaims(): Promise<MyWaiverClaims> {
  const { claims, priority, faab } = await authedGet<MyWaiverClaims>("/me/team/waivers");
  return { claims, priority: priority ?? null, faab: faab ?? null };
}

export async function cancelWaiverClaim(claimId: number): Promise<void> {
  const res = await fetch(`/api/backend/me/team/waivers/claim/${claimId}/cancel`, { method: "POST" });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Cancel failed (${res.status})`);
  }
}

// ESPN's Waiver Claims > Edit (2026-10-12): every pending claim's id,
// top first. A 409 means the claims changed since they were loaded.
export async function reorderWaiverClaims(claimIds: number[]): Promise<void> {
  const res = await fetch(`/api/backend/me/team/waivers/claims/order`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ claim_ids: claimIds }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Couldn't save your claim order (${res.status})`);
  }
}

export type WaiverPriorityRow = { team_id: number; team_name: string; priority: number };

// This week's real waiver order — league-wide visible, same trust
// reasoning as standings (app/routers/league.py).
export function getWaiverPriority(season: number, week: number, sessionCookie: string | undefined) {
  return getServer<{ week: number; priority_order: WaiverPriorityRow[] }>(
    `/seasons/${season}/waivers/priority?week=${week}`,
    sessionCookie
  );
}

export type ChatReaction = { emoji: string; count: number; reacted_by_me: boolean; reactor_names: string[] };

export type ChatReplyPreview = { id: number; owner_name: string; body: string };

export type ChatVideo = {
  // "processing" while the backend converts it (the poster shows, it
  // can't play yet); a message_updated event brings "ready" or "failed".
  status?: "processing" | "ready" | "failed";
  url: string | null;
  poster_url: string;
  width: number | null;
  height: number | null;
  duration: number | null;
};

export type ChatMessage = {
  id: number;
  conversation_id: number;
  owner_id: number;
  owner_name: string;
  owner_chat_color: string | null;
  owner_logo_url: string | null;
  body: string;
  image_url: string | null;
  // A posted video (backend app/domain/chat_video.py): signed links to
  // an H.264 MP4 and its poster frame, with its upright size and length.
  video?: ChatVideo | null;
  // Commish's Corner announcements only — a real headline the
  // commissioner wrote, distinct from the body. Always null for every
  // other conversation type (league/direct never set or accept one).
  title: string | null;
  // A bet shared from the bet tracker — rendered as a live BetCard
  // (components/bets/SharedBetCard.tsx).
  bet_id?: number | null;
  deleted: boolean;
  created_at: string;
  reply_to: ChatReplyPreview | null;
  mentions: number[];
  reactions: ChatReaction[];
  // Other participants (with Read Receipts on) whose last_read_message_id
  // has reached this message — see backend/app/domain/chat.py's
  // _build_seen_by_message. Meaningful mainly for group threads
  // (Commish's Corner, League); empty for a 1:1 DM's own messages,
  // which already has other_last_read_message_id for that purpose.
  seen_by: string[];
};

export type ChatAvatar = { owner_id: number; display_name: string; chat_color: string | null; logo_url: string | null };

export type ChatConversation = {
  id: number;
  type: "league" | "direct" | "commish_corner" | "group";
  // A group chat's name, if someone gave it one, and everyone in it but
  // you (an unnamed group's title). Null for every other type.
  name?: string | null;
  member_names?: string[] | null;
  member_count: number;
  other_owner_id: number | null;
  other_owner_name: string | null;
  other_owner_chat_color: string | null;
  other_owner_logo_url: string | null;
  // What the OTHER participant has read up to, in a direct conversation
  // — null for a group conversation (league/commish_corner), where "read
  // by whom" is ambiguous the same way iMessage itself never shows read
  // receipts in a group thread. Seeds MessageThread's read-receipt line;
  // kept live afterward by the "read" WebSocket event.
  other_last_read_message_id: number | null;
  // A few participants (fixed order — by owner_id) for the conversation
  // list's group-avatar-cluster on league/commish_corner rows, which have
  // no single "other person" a direct conversation's other_owner_* has.
  avatar_group: ChatAvatar[] | null;
  unread_count: number;
  last_message: { id: number; owner_name: string; body: string; created_at: string } | null;
  // Every type is postable except commish_corner, where only that
  // conversation's own league's commissioner can — computed server-side
  // (app/domain/chat.py's get_conversations_summary), the real
  // enforcement is server-side too (the WS message handler), this only
  // drives whether MessageComposer renders as locked.
  can_post: boolean;
};

// online is a snapshot at fetch time (backend's manager.is_connected) —
// PresenceContext (components/PresenceProvider.tsx) applies live
// `presence` WebSocket events on top of it while the app stays open.
export type ChatMember = { owner_id: number; display_name: string; team_name: string; online: boolean };

// Session-aware, same forwarded-cookie pattern as getMyWeek — returns
// null rather than throwing for "not signed in", which the chat page
// treats as "show a sign-in prompt instead of the app."
export async function getChatConversations(sessionCookie: string | undefined): Promise<ChatConversation[] | null> {
  if (!sessionCookie) return null;
  const res = await fetch(`${API_BASE_URL}/chat/conversations`, {
    cache: "no-store",
    headers: { Cookie: `session=${sessionCookie}` },
  });
  if (!res.ok) return null;
  const { conversations } = await res.json();
  return conversations;
}

export async function getChatConversationMessages(
  conversationId: number,
  opts?: { before?: number }
): Promise<ChatMessage[]> {
  const qs = opts?.before ? `?before=${opts.before}` : "";
  const { messages } = await authedGet<{ messages: ChatMessage[] }>(
    `/chat/conversations/${conversationId}/messages${qs}`
  );
  return messages;
}

export async function getChatMembers(): Promise<ChatMember[]> {
  const res = await fetch(`/api/backend/chat/members`);
  if (!res.ok) return [];
  const { members } = await res.json();
  return members;
}

// The full roster for a group conversation's "who's in this chat" info
// screen (league/commish_corner) — distinct from getChatMembers above,
// which is the whole league's DM-eligible pool, not one conversation's
// actual participants.
export async function getConversationMembers(conversationId: number): Promise<ChatAvatar[]> {
  const res = await fetch(`/api/backend/chat/conversations/${conversationId}/members`);
  if (!res.ok) return [];
  const { members } = await res.json();
  return members;
}

export type ChatGif = {
  id: string;
  description: string;
  url: string;
  preview_url: string;
  width: number | null;
  height: number | null;
};

// Thrown by searchGifs on a non-2xx response — carries the real HTTP
// status so the caller (GifPicker) can tell "GIF search isn't set up
// yet" (a 503, before a real GIPHY_API_KEY exists) apart from a plain
// network/upstream failure, which a message string alone can't
// reliably do (the 503's own detail text doesn't contain "503").
export class GifSearchError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// Backend proxies GIPHY server-side (app/providers/giphy.py) so the API
// key never reaches the client.
// Report and block (2026-10, the app's App Review rule for user-generated
// content, now on the web too). Reasons match backend REPORT_REASONS.
export type ChatReportReason = "harassment" | "hate" | "sexual" | "spam" | "other";

async function chatSafetyCall(path: string, method: "POST" | "DELETE", body?: unknown): Promise<void> {
  const res = await fetch(`/api/backend/chat${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? requestFailed(res.status));
  }
}

export function reportChatMessage(messageId: number, reason: ChatReportReason): Promise<void> {
  return chatSafetyCall(`/messages/${messageId}/report`, "POST", { reason });
}

export function blockChatOwner(ownerId: number): Promise<void> {
  return chatSafetyCall(`/blocks/${ownerId}`, "POST");
}

export function unblockChatOwner(ownerId: number): Promise<void> {
  return chatSafetyCall(`/blocks/${ownerId}`, "DELETE");
}

export async function listBlockedChatOwners(): Promise<{ owner_id: number; display_name: string }[]> {
  const { blocked } = await authedGet<{ blocked: { owner_id: number; display_name: string }[] }>("/chat/blocks");
  return blocked;
}

export async function searchGifs(query: string): Promise<ChatGif[]> {
  const res = await fetch(`/api/backend/chat/gifs?search=${encodeURIComponent(query)}`);
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new GifSearchError(res.status, data?.detail ?? `GIF search failed: ${res.status}`);
  }
  const { gifs } = await res.json();
  return gifs;
}

export async function startDirectConversation(ownerId: number): Promise<number> {
  const res = await fetch(`/api/backend/chat/conversations/direct`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner_id: ownerId }),
  });
  if (!res.ok) throw new Error(`Failed to start conversation: ${res.status}`);
  const { conversation_id } = await res.json();
  return conversation_id;
}

// Two or more people: a group chat. The same people as an existing
// group opens that group; one person opens your DM.
export async function startGroupConversation(ownerIds: number[], name?: string): Promise<number> {
  const res = await fetch(`/api/backend/chat/conversations/group`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner_ids: ownerIds, name: name || null }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.detail ?? `Failed to start the group (${res.status})`);
  return data.conversation_id;
}

export async function fetchChatConversations(): Promise<ChatConversation[] | null> {
  const res = await fetch(`/api/backend/chat/conversations`, { cache: "no-store" });
  if (!res.ok) return null;
  const { conversations } = await res.json();
  return conversations;
}

export async function addChatParticipants(conversationId: number, ownerIds: number[]): Promise<ChatAvatar[]> {
  const res = await fetch(`/api/backend/chat/conversations/${conversationId}/participants`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner_ids: ownerIds }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.detail ?? `Couldn't add them (${res.status})`);
  return data.members;
}

export async function renameGroupChat(conversationId: number, name: string): Promise<void> {
  const res = await fetch(`/api/backend/chat/conversations/${conversationId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error(`Couldn't rename the group (${res.status})`);
}

// Off your own list, history included, for you only. A new message
// from anyone brings it back.
export async function deleteConversation(conversationId: number): Promise<void> {
  const res = await fetch(`/api/backend/chat/conversations/${conversationId}`, { method: "DELETE" });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.detail ?? `Couldn't delete that chat (${res.status})`);
}

export async function markConversationRead(conversationId: number): Promise<void> {
  await fetch(`/api/backend/chat/conversations/${conversationId}/read`, {
    method: "POST",
  });
}

export type ReceiptPerson = { owner_id: number; name: string; opened_at: string | null };
export type AnnouncementReceipts = {
  total: number;
  seen: ReceiptPerson[];
  not_seen: ReceiptPerson[];
  receipts_off: number;
  opened: ReceiptPerson[];
  has_link: boolean;
};

// Commish Corner read tracking (2026-10): who has seen a post, who
// hasn't, and who opened its link. Commissioner / poster only.
export async function getAnnouncementReceipts(messageId: number): Promise<AnnouncementReceipts | null> {
  const res = await fetch(`/api/backend/chat/messages/${messageId}/receipts`);
  if (!res.ok) return null;
  return res.json();
}

// Fire-and-forget; keepalive so it survives the tab navigating away.
export function recordAnnouncementLinkOpen(messageId: number, url: string): void {
  void fetch(`/api/backend/chat/messages/${messageId}/link-open`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
    keepalive: true,
  }).catch(() => {});
}

export async function reactToMessage(messageId: number, emoji: string): Promise<void> {
  await fetch(`/api/backend/chat/messages/${messageId}/react`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ emoji }),
  });
}

export async function deleteChatMessage(messageId: number): Promise<void> {
  await fetch(`/api/backend/chat/messages/${messageId}`, {
    method: "DELETE",
  });
}

// Mints a short-lived ticket via the frontend's own same-origin route
// (app/auth/ticket/route.ts), which reads the first-party cookie
// server-side — never touched by Safari's ITP — and forwards it to
// the backend. Null if the visitor isn't actually signed in (the
// ticket route reads no cookie at all) or the mint call itself fails.
export async function getChatWsTicket(): Promise<string | null> {
  const res = await fetch("/auth/ticket?purpose=ws", { method: "POST" });
  if (!res.ok) return null;
  const { ticket } = await res.json();
  return ticket ?? null;
}

// --- Watch Party (backend/app/routers/watch_party.py) ---

export type WatchPartyRoom = {
  id: number;
  name: string;
  // "party": an open watch party anyone in the league can join (2026-10).
  kind: "open" | "private" | "party";
  created_by_owner_id: number;
  host_name?: string | null;
  member_count: number;
  // The real chat conversation this room's text chat reuses (Phase 3)
  // — see backend/app/queries/watch_party.py's own docstring.
  conversation_id: number;
  // Real occupancy (Phase 4) — is anyone actually connected right now,
  // not the same thing as member_count (who COULD join).
  is_live: boolean;
  // The game on the room's TV (ESPN event id) and how far behind the
  // live data it runs — the room holds that game back this long so
  // nothing spoils the stream (lib/loungeLive.ts). Optional for an
  // older backend.
  tv_game_id?: string | null;
  tv_delay_seconds?: number;
  watchers?: { owner_id: number; display_name: string }[];
};

export type WatchPartyRoomsResponse = {
  open_room: WatchPartyRoom;
  // Open watch parties (optional for an older backend).
  party_rooms?: WatchPartyRoom[];
  private_rooms: WatchPartyRoom[];
};

/** "Start a watch party": an open room anyone in the league can join,
 *  optionally with a game already on its TV. Returns the room id. */
export async function createWatchParty(gameId?: string | null): Promise<number> {
  const res = await fetch(`/api/backend/watch-party/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "party", game_id: gameId ?? null }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Couldn't start the party: ${res.status}`);
  }
  return (await res.json()).id;
}

/** Ends an open watch party (its host or the commissioner). */
export async function endWatchParty(roomId: number): Promise<void> {
  const res = await fetch(`/api/backend/watch-party/rooms/${roomId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(`Couldn't end the party: ${res.status}`);
}

export async function getWatchPartyRooms(): Promise<WatchPartyRoomsResponse> {
  return authedGet<WatchPartyRoomsResponse>("/watch-party/rooms");
}

export async function createWatchPartyRoom(name: string, invitedOwnerIds: number[]): Promise<number> {
  const res = await fetch(`/api/backend/watch-party/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, invited_owner_ids: invitedOwnerIds }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Failed to create party: ${res.status}`);
  }
  const { id } = await res.json();
  return id;
}

// A private room's members, for the "Manage" panel (Phase 4) — the
// creator or league commissioner only; see backend's remove_room_member.
export type WatchPartyRoomMember = { owner_id: number; display_name: string };

export async function getWatchPartyRoomMembers(
  roomId: number
): Promise<{ members: WatchPartyRoomMember[]; created_by_owner_id: number }> {
  return authedGet(`/watch-party/rooms/${roomId}/members`);
}

export async function removeWatchPartyRoomMember(roomId: number, targetOwnerId: number): Promise<void> {
  const res = await fetch(`/api/backend/watch-party/rooms/${roomId}/members/${targetOwnerId}`, { method: "DELETE" });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Failed to remove member: ${res.status}`);
  }
}

export type WatchPartyToken = { token: string; url: string; room_name: string };

// A fresh token per join (not cached/reused across sessions) — see
// watch_party.py's TOKEN_TTL_SECONDS comment on why this is minted
// per-join rather than once and stored.
export async function getWatchPartyToken(roomId: number): Promise<WatchPartyToken> {
  const res = await fetch(`/api/backend/watch-party/rooms/${roomId}/token`, { method: "POST" });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Failed to get a room token: ${res.status}`);
  }
  return res.json();
}

// Same "long-lived ticket" purpose as the video token above, minted
// the same short-lived-ticket way as chat/gamecast's own WS — see
// backend/app/auth/session.py's WATCH_PARTY_WS_TICKET_MAX_AGE_SECONDS.
export async function getWatchPartyWsTicket(): Promise<string | null> {
  const res = await fetch("/auth/ticket?purpose=watch_party_ws", { method: "POST" });
  if (!res.ok) return null;
  const { ticket } = await res.json();
  return ticket ?? null;
}

export function getWatchPartyWebSocketUrl(ticket: string, roomId: number): string {
  return `${API_BASE_URL.replace(/^http/, "ws")}/watch-party/ws?ticket=${encodeURIComponent(ticket)}&room_id=${roomId}`;
}

// --- Lounge (backend/app/routers/lounge.py) — standalone password-
// protected video rooms, unrelated to Watch Party's own "League
// Lounge" open room. Creating/listing/closing a room requires a
// signed-in session (no league membership required); getting a room's
// public metadata and joining it need no account at all — see
// backend/app/routers/lounge.py's own docstring.

export type LoungeRoom = {
  id: number;
  slug: string;
  name: string;
  closed: boolean;
  created_at: string;
  invited?: { user_id: number; name: string }[];
};

export type LoungeInvite = { id: number; slug: string; name: string; host_name: string; invited_at: string };

async function sendJson<T>(path: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/backend${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(typeof data?.detail === "string" ? data.detail : `Request failed: ${res.status}`);
  }
  return res.json();
}

// Friends you invite to a lounge get in without the password.
export async function inviteToLounge(roomId: number, userIds: number[]) {
  return sendJson<{ invited: number; new: number }>(`/lounge/rooms/${roomId}/invites`, "POST", { user_ids: userIds });
}
export async function uninviteFromLounge(roomId: number, userId: number) {
  return sendJson<unknown>(`/lounge/rooms/${roomId}/invites/${userId}`, "DELETE");
}
export async function listLoungeInvites(): Promise<LoungeInvite[]> {
  return (await authedGet<{ invites: LoungeInvite[] }>("/lounge/invites")).invites;
}

// ---- Friends (backend/app/routers/friends.py) — accounts, not league owners.
export type FriendRelationship = "friends" | "outgoing" | "incoming" | "none";
export type FriendPerson = {
  user_id: number;
  name: string;
  username: string | null;
  photo_url: string | null;
  shared_leagues?: string[];
  relationship?: FriendRelationship;
};
export type FriendsList = { friends: FriendPerson[]; incoming: FriendPerson[]; outgoing: FriendPerson[] };

export const getFriends = () => authedGet<FriendsList>("/friends");
export const getMyUsername = async () => (await authedGet<{ username: string | null }>("/friends/me")).username;
export const setMyUsername = (username: string) => sendJson<{ username: string }>("/friends/me/username", "PUT", { username });
export const searchFriends = async (q: string) =>
  (await authedGet<{ results: FriendPerson[] }>(`/friends/search?q=${encodeURIComponent(q)}`)).results;
export const getPlayedWith = async () => (await authedGet<{ people: FriendPerson[] }>("/friends/played-with")).people;
export const sendFriendRequest = (userId: number) =>
  sendJson<{ relationship: FriendRelationship }>("/friends/requests", "POST", { user_id: userId });
export const acceptFriend = (userId: number) =>
  sendJson<{ relationship: FriendRelationship }>(`/friends/requests/${userId}/accept`, "POST");
export const removeFriend = (userId: number) => sendJson<unknown>(`/friends/${userId}`, "DELETE");

export async function listMyLoungeRooms(): Promise<LoungeRoom[]> {
  const { rooms } = await authedGet<{ rooms: LoungeRoom[] }>("/lounge/rooms");
  return rooms;
}

export async function createLoungeRoom(name: string, password: string): Promise<{ id: number; slug: string; name: string }> {
  const res = await fetch(`/api/backend/lounge/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, password }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Failed to create lounge: ${res.status}`);
  }
  return res.json();
}

export async function closeLoungeRoom(roomId: number): Promise<void> {
  const res = await fetch(`/api/backend/lounge/rooms/${roomId}`, { method: "DELETE" });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Failed to close lounge: ${res.status}`);
  }
}

// Public — no cookie needed, so this goes straight to the backend
// (same reasoning as getNflScoreboard's own direct API_BASE_URL call
// for the logged-out homepage ticker) rather than through the authed
// /api/backend proxy. Returns null on a 404 (unknown slug) instead of
// throwing, so a server component can render a "not found" state.
export async function getLoungeRoomMeta(slug: string): Promise<{ name: string; closed: boolean } | null> {
  try {
    return await get<{ name: string; closed: boolean }>(`/lounge/rooms/${encodeURIComponent(slug)}`);
  } catch {
    return null;
  }
}

export type LoungeJoinResult = { token: string; url: string; room_name: string; display_name: string };

// Public join — still routed through /api/backend even though it
// needs no cookie, so an already-logged-in joiner's session cookie (if
// any) is still forwarded the same ITP-safe way every other same-
// origin-proxied call already is; a fully logged-out guest simply has
// no cookie to forward, which the proxy already tolerates.
export async function joinLoungeRoom(
  slug: string,
  // password is optional client-side because the room's own creator
  // never needs one (see backend/app/routers/lounge.py's join route) —
  // every other joiner still gets a 401 from the backend if they omit
  // or get it wrong.
  body: { password?: string; display_name?: string }
): Promise<LoungeJoinResult> {
  const res = await fetch(`/api/backend/lounge/rooms/${encodeURIComponent(slug)}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? `Couldn't join: ${res.status}`);
  }
  return res.json();
}

export type FantasyDigestMatchup = {
  matchup_id: number;
  home: { team_name: string; owner_name: string; score: number | null };
  away: { team_name: string; owner_name: string; score: number | null };
  sweat: { score: number; label: string | null };
};

export type FantasyDigest = {
  type: "fantasy_digest";
  season: number;
  week: number;
  matchups: FantasyDigestMatchup[];
};

// Same idea, for the chug video upload (ChugUpload.tsx) — see
// getChatWsTicket just above.
export async function getChugUploadTicket(): Promise<string | null> {
  const res = await fetch("/auth/ticket?purpose=chug_upload", { method: "POST" });
  if (!res.ok) return null;
  const { ticket } = await res.json();
  return ticket ?? null;
}

export const MAX_CHAT_VIDEO_BYTES = 250 * 1024 * 1024;

// Posts a video to a chat (backend POST /chat/conversations/{id}/video).
// Goes straight to the backend with a chat_upload ticket, like the chug
// upload, since a video is far over a Vercel function's body limit. The
// backend converts it and sends the message itself; it reaches this
// thread over the chat socket like any other. The response is a space
// every ~20s while it converts, then one JSON line.
export async function postChatVideo(
  conversationId: number,
  file: File,
  body: string,
  replyToId: number | null,
  onProgress: (fraction: number) => void
): Promise<ChatMessage> {
  const res = await fetch("/auth/ticket?purpose=chat_upload", { method: "POST" });
  const { ticket } = res.ok ? await res.json() : { ticket: null };
  if (!ticket) throw new Error("Not signed in");
  const form = new FormData();
  form.append("video", file, file.name || "video.mp4");
  form.append("body", body);
  if (replyToId !== null) form.append("reply_to_id", String(replyToId));
  const text = await new Promise<string>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE_URL}/chat/conversations/${conversationId}/video?ticket=${encodeURIComponent(ticket)}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.responseText);
      else {
        let detail = `Upload failed (${xhr.status})`;
        try {
          detail = JSON.parse(xhr.responseText).detail ?? detail;
        } catch {}
        reject(new Error(detail));
      }
    };
    xhr.onerror = () => reject(new Error("The upload didn't go through. Check your connection and try again."));
    xhr.send(form);
  });
  const last = text.trim().split("\n").pop() ?? "";
  const result = JSON.parse(last) as { message?: ChatMessage; error?: string };
  if (!result.message) throw new Error(result.error ?? "Something went wrong posting that video.");
  return result.message;
}

// ws:// for a plain http API_BASE_URL, wss:// for https — same origin
// and port as every other backend call, just a different scheme. The
// WS handshake itself is still a direct cross-site browser request —
// can't go through the /api/backend proxy (that's plain HTTP, not a
// protocol upgrade) — so it carries the ticket above in the URL
// instead of relying on the backend's own cookie reaching it.
export function getChatWebSocketUrl(ticket: string): string {
  return `${API_BASE_URL.replace(/^http/, "ws")}/chat/ws?ticket=${encodeURIComponent(ticket)}`;
}

// ---- Keeper league (Settings-adjacent /keepers page) — see
// backend/app/routers/keepers.py. Scoped entirely to the session's own
// owner_id server-side; there's no owner_id param anywhere here.
export type KeeperRules = {
  season: number;
  max_keepers: number;
  max_consecutive_years: number | null;
  keeper_deadline: string | null;
  locked_at: string | null;
  is_open: boolean;
  // The league's real draft time (draft_config.scheduled_start, same
  // value DraftCountdownCard.tsx counts down to) — null if no draft has
  // been scheduled yet. Drives KeepersPanel.tsx's "locks automatically
  // in..." countdown once within an hour of it (see the keeper
  // auto-lock scheduler job, backend/app/scheduler.py).
  draft_scheduled_start: string | null;
};

export type KeeperPoolPlayer = {
  espn_player_id: number;
  player_name: string;
  position: string | null;
  pro_team: string | null;
  // False once max_consecutive_years has already been hit for this
  // player — the picker greys these out instead of letting them get
  // picked and rejected by the PUT below.
  eligible: boolean;
  consecutive_years_if_kept: number;
};

export type KeeperSelection = {
  id: number;
  season: number;
  owner_id: number;
  espn_player_id: number;
  player_name: string;
  consecutive_years_kept: number;
  espn_synced_at: string | null;
  created_at: string;
};

export type MyKeepers = {
  rules: KeeperRules;
  roster_pool: KeeperPoolPlayer[];
  selections: KeeperSelection[];
};

async function _keepersRequest<T>(path: string, method: string, body?: object): Promise<T> {
  const res = await fetch(`/api/backend/keepers${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? requestFailed(res.status));
  }
  return res.json();
}

export function getMyKeepers(): Promise<MyKeepers> {
  return _keepersRequest("/me", "GET");
}

export function updateMyKeepers(espnPlayerIds: number[]): Promise<{ selections: KeeperSelection[] }> {
  return _keepersRequest("/me", "PUT", { espn_player_ids: espnPlayerIds });
}

// Read access open to any member (backend enforces via
// require_active_league_id, not commissioner-only) — the Keeper Rules
// commissioner UI (2026-09-03) uses this to pre-fill its edit form.
// Season is resolved server-side (ACTIVE_SEASON), same as
// getScoringRules — the caller doesn't need to already know it.
export function getKeeperRules(): Promise<KeeperRules> {
  return _keepersRequest("/rules", "GET");
}

// Commissioner-only — backend/app/routers/keepers.py checks
// is_commissioner itself; these just surface a 403 as a thrown Error
// like every other request helper here if a non-commissioner calls them.
export function setKeeperRules(rules: {
  season: number;
  max_keepers: number;
  max_consecutive_years: number | null;
  keeper_deadline: string | null;
}): Promise<KeeperRules> {
  return _keepersRequest("/rules", "PUT", rules);
}

export function lockKeeperRules(season: number): Promise<KeeperRules> {
  return _keepersRequest("/rules/lock", "POST", { season });
}

export function unlockKeeperRules(season: number): Promise<KeeperRules> {
  return _keepersRequest("/rules/unlock", "POST", { season });
}

// ---- Feedback (Settings > Feedback) -------------------------------------

export type FeedbackItem = {
  id: number;
  submitted_by: string;
  message: string;
  page_url: string | null;
  // A screenshot attached via the same Vercel Blob upload flow chat
  // images use (app/api/chat/upload/route.ts — one Blob store for the
  // whole app, no feedback-specific upload endpoint needed). Validated
  // server-side (app/image_url.py) before ever being stored.
  image_url: string | null;
  created_at: string;
};

// Any signed-in account can submit — routed through /api/backend (not
// straight to the backend) for the same reason every other authenticated
// write in this file is: a direct browser->backend fetch depends on the
// browser sending the backend's cross-site cookie, which Safari's ITP
// blocks by default even with SameSite=None.
export async function submitFeedback(message: string, pageUrl: string | null, imageUrl: string | null): Promise<void> {
  const res = await fetch("/api/backend/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, page_url: pageUrl, image_url: imageUrl }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? requestFailed(res.status));
  }
}

// Commissioner-only — the backend itself enforces this (a live per-league
// check, see app/auth/league_context.py's require_league_commissioner), this
// is just the fetch; FeedbackSection.tsx only calls it when isCommissioner.
export async function getFeedback(): Promise<{ items: FeedbackItem[] }> {
  const res = await fetch("/api/backend/feedback", { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`GET /feedback failed: ${res.status}`);
  }
  return res.json();
}

// ---- Admin dashboard / product intelligence (2026-09) — site-owner-only
// visibility into who's using The Weekend and how. Backed by
// app/routers/admin.py, gated the same way as every other /admin/* route
// (require_commissioner_of(DEFAULT_LEAGUE_ID), not "any league's
// commissioner" — see that router's own docstring). See
// ANALYTICS_EVENTS.md and ADMIN_SECURITY.md at the repo root for the
// full design. -----------------------------------------------------

export type OnlineOwner = { owner_id: number; display_name: string };

export type AdminOverview = {
  window_days: number;
  total_users: number;
  new_users: number;
  active_users: number;
  total_leagues: number;
  active_leagues: number;
  // Real historical owners actually linked to a signed-up account (see
  // leagues.py's claim_owner) — distinct from total_users: someone can
  // sign up and never claim/link at all (the recent "No team found for
  // this owner" bug this exact gap caused).
  total_owners_claimed: number;
  online_now: number;
  // null until the very first analytics event has ever been recorded.
  // The frontend captions every count with "since {this date}" so a
  // small number reads as "collection just started," not "nobody's
  // here" — see app/queries/admin_overview.py's own docstring.
  tracking_started_at: string | null;
};

export type NavigationHeatmapRoute = { event_name: string; views: number; sessions: number; unique_owners: number };
export type NavigationHeatmap = { window_days: number; total_views: number; routes: NavigationHeatmapRoute[] };

export type FeatureUsageRow = { event_name: string; uses: number; unique_owners: number };
export type FeatureUsage = { window_days: number; features: FeatureUsageRow[] };

// Admin > Engagement (GET /admin/engagement) — days bucketed in
// America/Chicago, activity counted per owner.
export type EngagementDay = { day: string; dau: number; wau: number; mau: number };
export type AdminEngagement = {
  window_days: number;
  timezone: string;
  summary: {
    dau: number;
    wau: number;
    mau: number;
    avg_dau: number;
    stickiness: number | null;
    sessions: number;
    avg_pages_per_session: number;
    median_session_seconds: number;
  };
  series: EngagementDay[];
  platforms: { platform: string; device_type: string; owners: number; events: number }[];
  when_active: { dow: number; hour: number; events: number }[];
  retention: { day: number; eligible: number; retained: number; rate: number | null }[];
  cohorts: { week: string; size: number; weeks: (number | null)[] }[];
  funnel: { step: string; label: string; count: number }[];
};

// Admin > Live (GET /admin/live).
export type AdminLive = {
  people: {
    owner_id: number;
    display_name: string;
    route: string | null;
    event_name: string | null;
    platform: string | null;
    device_type: string | null;
    last_seen: string | null;
    connected: boolean;
  }[];
  feed: {
    created_at: string;
    event_name: string;
    event_type: string;
    route: string | null;
    platform: string | null;
    device_type: string | null;
    display_name: string | null;
  }[];
  last_hour: { events: number; owners: number };
};

// Admin > Navigation's path section (GET /admin/paths).
export type AdminPaths = {
  window_days: number;
  transitions: { from_page: string; to_page: string; moves: number }[];
  entries: { event_name: string; sessions: number }[];
  exits: { event_name: string; sessions: number; bounces: number }[];
};

// Admin > Errors (GET /admin/errors, /admin/errors/{fingerprint}).
export type AdminErrorExplanation = {
  headline: string;
  what: string;
  impact: string;
  next_step: string;
  severity: "low" | "medium" | "high";
};

export type AdminErrorGroup = {
  fingerprint: string;
  source: "client" | "server";
  message: string;
  route: string | null;
  occurrences: number;
  affected: number;
  first_seen: string;
  last_seen: string;
  first_ever: string | null;
  explanation?: AdminErrorExplanation;
};
export type AdminErrors = {
  window_days: number;
  occurrences: number;
  server: number;
  client: number;
  kinds: number;
  groups: AdminErrorGroup[];
};
export type AdminErrorDetail = {
  fingerprint: string;
  explanation?: AdminErrorExplanation;
  occurrences: {
    created_at: string;
    source: "client" | "server";
    message: string;
    stack: string | null;
    route: string | null;
    method: string | null;
    status_code: number | null;
    platform: string | null;
    os: string | null;
    screen: string | null;
    who: string | null;
  }[];
  daily: { day: string; occurrences: number }[];
};

// Admin > Security (GET /admin/security).
export type AdminSecurity = {
  window_days: number;
  by_kind: { kind: string; events: number; ips: number }[];
  top_ips: { ip: string; events: number; failed_logins: number; emails_tried: number; last_seen: string }[];
  top_paths: { path: string; kind: string; events: number }[];
  targeted_accounts: { email: string; failed_logins: number; ips: number; last_seen: string; real_account: boolean }[];
  recent: {
    created_at: string;
    kind: string;
    email: string | null;
    ip: string | null;
    method: string | null;
    path: string | null;
    user_agent: string | null;
    who: string | null;
  }[];
};

// Admin > Audit Log (GET /admin/audit).
export type AdminAuditLog = {
  total: number;
  entries: {
    id: number;
    created_at: string;
    action: string;
    method: string;
    path: string;
    target: string | null;
    status_code: number;
    actor: string | null;
    actor_user_id: number | null;
  }[];
};

// The admin nav's attention dots (GET /admin/badges) — last 24 hours.
export type AdminBadges = { crashes: number; errors: number; security: number };

// App crashes reported by lib/crashReporter.ts (GET /admin/crashes).
export type CrashReport = {
  created_at: string;
  route: string | null;
  platform: string | null;
  display_name: string | null;
  metadata: {
    trail?: string;
    uptime_s?: number;
    silent_s?: number;
    os?: string;
    screen?: string;
    native?: boolean;
  };
};
export type CrashReports = {
  window_days: number;
  crashes: number;
  affected_owners: number;
  by_route: { route: string; crashes: number; affected_owners: number }[];
  by_device: { os: string; screen: string; crashes: number; affected_owners: number }[];
  recent: CrashReport[];
};

// Daily signups/events/active-owners, zero-filled for every day in the
// window (see app/queries/admin_overview.py's get_timeseries — real,
// genuinely sparse infrastructure today, not a fabricated trend line).
export type AdminTimeseriesDay = { day: string; signups: number; events: number; active_owners: number };
export type AdminTimeseries = { window_days: number; days: AdminTimeseriesDay[] };

export type AdminActivityItem = { kind: "signup" | "league_created" | "feedback"; label: string; created_at: string };
export type AdminActivity = { activity: AdminActivityItem[] };

export type AdminAlert = { severity: "info" | "warning"; message: string };
export type AdminAlerts = { alerts: AdminAlert[] };

export type AdminSystemHealth = {
  db: { reachable: boolean; pool_size: number; pool_idle: number; pool_max: number };
  websocket_connections: { chat: number; draft: number; gamecast: number };
  uptime_seconds: number;
  // {job_name: ISO timestamp of its last successful finish} — a job
  // that's off or hasn't ticked yet since this process started just
  // never appears (see app/scheduler_status.py's own docstring).
  jobs: Record<string, string>;
};

export type AdminUserRow = {
  user_id: number;
  owner_id: number | null;
  display_name: string;
  email: string | null;
  created_at: string;
  // Independent of league role (app/auth/league_context.py's
  // is_site_admin) — a real commissioner isn't necessarily an admin,
  // and vice versa. Grantable via setAdminUserIsAdmin below.
  is_admin: boolean;
  league_count: number;
  is_commissioner_anywhere: boolean;
  last_active: string | null;
};
export type AdminUserStatus = "all" | "active" | "inactive" | "new" | "commissioner" | "multiple_leagues" | "no_league";
export type AdminUserList = { total: number; users: AdminUserRow[] };

export type AdminUserActivityEvent = {
  event_name: string;
  event_type: string;
  route: string | null;
  metadata: Record<string, unknown>;
  device_type: string | null;
  platform: string | null;
  created_at: string;
};
export type AdminUserDetail = AdminUserRow & {
  leagues: { league_id: number; league_name: string; role: string; joined_at: string }[];
  recent_activity: AdminUserActivityEvent[];
  // Empty means DELETE /admin/users/{id} (deleteAdminUser below) will
  // succeed — a non-empty reason list means this account has real
  // linked data (an owner, league membership, a poll, feedback, …)
  // and the backend will refuse a hard delete outright.
  delete_blockers: string[];
};

export type AdminLeagueRow = {
  id: number;
  name: string;
  created_at: string;
  member_count: number;
  recent_events: number;
  active_members: number;
  source: "espn" | "sleeper" | "app";
};
export type AdminLeagueList = { window_days: number; leagues: AdminLeagueRow[] };

export type AdminLeagueMember = {
  user_id: number;
  owner_id: number | null;
  display_name: string;
  role: string;
  joined_at: string;
  team_name: string | null;
  last_active: string | null;
  recent_events: number;
};
export type AdminLeagueDetail = {
  id: number;
  name: string;
  created_at: string;
  invite_code: string;
  members: AdminLeagueMember[];
};

// Server-side reads for each admin page's first paint — getServerOrNull
// turns a 403 (signed in, not the site owner) into null rather than
// throwing, so the page can render a plain "not authorized" message
// instead of a crashed error boundary.
export async function getOnlineOwnersServer(sessionCookie: string | undefined): Promise<OnlineOwner[] | null> {
  const data = await getServerOrNull<{ owners: OnlineOwner[] }>("/admin/online", sessionCookie);
  return data ? data.owners : null;
}

export async function getAdminOverviewServer(
  sessionCookie: string | undefined,
  days = 7
): Promise<AdminOverview | null> {
  return getServerOrNull<AdminOverview>(`/admin/overview?days=${days}`, sessionCookie);
}

export async function getNavigationHeatmapServer(
  sessionCookie: string | undefined,
  days = 30
): Promise<NavigationHeatmap | null> {
  return getServerOrNull<NavigationHeatmap>(`/admin/navigation?days=${days}`, sessionCookie);
}

export async function getFeatureUsageServer(
  sessionCookie: string | undefined,
  days = 30
): Promise<FeatureUsage | null> {
  return getServerOrNull<FeatureUsage>(`/admin/features?days=${days}`, sessionCookie);
}

export async function getAdminEngagementServer(
  sessionCookie: string | undefined,
  days = 30
): Promise<AdminEngagement | null> {
  return getServerOrNull<AdminEngagement>(`/admin/engagement?days=${days}`, sessionCookie);
}

export async function getAdminLiveServer(sessionCookie: string | undefined): Promise<AdminLive | null> {
  return getServerOrNull<AdminLive>("/admin/live", sessionCookie);
}

export async function getAdminPathsServer(sessionCookie: string | undefined, days = 30): Promise<AdminPaths | null> {
  return getServerOrNull<AdminPaths>(`/admin/paths?days=${days}`, sessionCookie);
}

export async function getAdminErrorsServer(sessionCookie: string | undefined, days = 7): Promise<AdminErrors | null> {
  return getServerOrNull<AdminErrors>(`/admin/errors?days=${days}`, sessionCookie);
}

export async function getAdminSecurityServer(
  sessionCookie: string | undefined,
  days = 7
): Promise<AdminSecurity | null> {
  return getServerOrNull<AdminSecurity>(`/admin/security?days=${days}`, sessionCookie);
}

export async function getAdminAuditLogServer(sessionCookie: string | undefined): Promise<AdminAuditLog | null> {
  return getServerOrNull<AdminAuditLog>("/admin/audit?limit=50", sessionCookie);
}

export async function getCrashReportsServer(
  sessionCookie: string | undefined,
  days = 30
): Promise<CrashReports | null> {
  return getServerOrNull<CrashReports>(`/admin/crashes?days=${days}`, sessionCookie);
}

export async function getAdminTimeseriesServer(
  sessionCookie: string | undefined,
  days = 30
): Promise<AdminTimeseries | null> {
  return getServerOrNull<AdminTimeseries>(`/admin/timeseries?days=${days}`, sessionCookie);
}

export async function getAdminActivityServer(
  sessionCookie: string | undefined,
  limit = 15
): Promise<AdminActivity | null> {
  return getServerOrNull<AdminActivity>(`/admin/activity?limit=${limit}`, sessionCookie);
}

export async function getAdminAlertsServer(sessionCookie: string | undefined): Promise<AdminAlerts | null> {
  return getServerOrNull<AdminAlerts>("/admin/alerts", sessionCookie);
}

export async function getAdminSystemHealthServer(
  sessionCookie: string | undefined
): Promise<AdminSystemHealth | null> {
  return getServerOrNull<AdminSystemHealth>("/admin/system-health", sessionCookie);
}

export async function listAdminUsersServer(
  sessionCookie: string | undefined,
  status: AdminUserStatus = "all"
): Promise<AdminUserList | null> {
  return getServerOrNull<AdminUserList>(`/admin/users?status=${status}`, sessionCookie);
}

export async function listAdminLeaguesServer(
  sessionCookie: string | undefined,
  days = 7
): Promise<AdminLeagueList | null> {
  return getServerOrNull<AdminLeagueList>(`/admin/leagues?days=${days}`, sessionCookie);
}

export async function getAdminUserDetailServer(
  sessionCookie: string | undefined,
  userId: number | string
): Promise<AdminUserDetail | null> {
  return getServerOrNull<AdminUserDetail>(`/admin/users/${userId}`, sessionCookie);
}

export async function getAdminLeagueDetailServer(
  sessionCookie: string | undefined,
  leagueId: number | string,
  days = 7
): Promise<AdminLeagueDetail | null> {
  return getServerOrNull<AdminLeagueDetail>(`/admin/leagues/${leagueId}?days=${days}`, sessionCookie);
}

// Client-side counterparts — for interactive re-fetches (search/filter,
// polling "online now", switching a time window) without a full page
// reload.
async function _adminGet<T>(path: string): Promise<T> {
  const res = await fetch(`/api/backend${path}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`GET ${path} failed: ${res.status}`);
  return res.json();
}

export function getOnlineOwners(): Promise<{ owners: OnlineOwner[] }> {
  return _adminGet("/admin/online");
}

export function getAdminOverview(days = 7): Promise<AdminOverview> {
  return _adminGet(`/admin/overview?days=${days}`);
}

export function getNavigationHeatmap(days = 30): Promise<NavigationHeatmap> {
  return _adminGet(`/admin/navigation?days=${days}`);
}

export function getFeatureUsage(days = 30): Promise<FeatureUsage> {
  return _adminGet(`/admin/features?days=${days}`);
}

export function getAdminEngagement(days = 30): Promise<AdminEngagement> {
  return _adminGet(`/admin/engagement?days=${days}`);
}

export function getAdminLive(): Promise<AdminLive> {
  return _adminGet("/admin/live");
}

export function getAdminPaths(days = 30): Promise<AdminPaths> {
  return _adminGet(`/admin/paths?days=${days}`);
}

export function getAdminErrors(days = 7): Promise<AdminErrors> {
  return _adminGet(`/admin/errors?days=${days}`);
}

export function getAdminErrorDetail(fingerprint: string): Promise<AdminErrorDetail> {
  return _adminGet(`/admin/errors/${encodeURIComponent(fingerprint)}`);
}

export function getAdminSecurity(days = 7): Promise<AdminSecurity> {
  return _adminGet(`/admin/security?days=${days}`);
}

export function getAdminAuditLog(limit = 50, offset = 0): Promise<AdminAuditLog> {
  return _adminGet(`/admin/audit?limit=${limit}&offset=${offset}`);
}

// Admin > Recaps (GET /admin/recaps) — each week's recap release,
// push reach, and who read it.
export type AdminRecapWeek = {
  week: number;
  released_at: string | null;
  notified: number;
  member_count: number;
  readers: { owner_id: number; display_name: string; first_opened_at: string; opens: number; source: string | null }[];
  not_read: { owner_id: number; display_name: string }[];
};
export type AdminRecaps = { league_id: number; league_name: string | null; season: number; weeks: AdminRecapWeek[] };

export function getAdminRecaps(): Promise<AdminRecaps> {
  return _adminGet("/admin/recaps");
}

export async function getAdminRecapsServer(sessionCookie: string | undefined): Promise<AdminRecaps | null> {
  return getServer<AdminRecaps>("/admin/recaps", sessionCookie).catch(() => null);
}

// The 2027 waitlist (GET /admin/waitlist, 2026-10-24): signups from the
// public /waitlist page and the "Get this for your league" share links.
export type WaitlistSignup = {
  id: number;
  email: string;
  name: string | null;
  role: "commissioner" | "player";
  league_size: number | null;
  platform: "espn" | "sleeper" | "yahoo" | "nfl" | "other" | "none" | null;
  note: string | null;
  ref: string | null;
  created_at: string;
};
export type AdminWaitlist = { count: number; commissioners: number; players_represented: number; signups: WaitlistSignup[] };

export async function getAdminWaitlistServer(sessionCookie: string | undefined): Promise<AdminWaitlist | null> {
  return getServer<AdminWaitlist>("/admin/waitlist", sessionCookie).catch(() => null);
}

export function getAdminBadges(): Promise<AdminBadges> {
  return _adminGet("/admin/badges");
}

export function getCrashReports(days = 30): Promise<CrashReports> {
  return _adminGet(`/admin/crashes?days=${days}`);
}

export function getAdminTimeseries(days = 30): Promise<AdminTimeseries> {
  return _adminGet(`/admin/timeseries?days=${days}`);
}

export function getAdminActivity(limit = 15): Promise<AdminActivity> {
  return _adminGet(`/admin/activity?limit=${limit}`);
}

export function getAdminAlerts(): Promise<AdminAlerts> {
  return _adminGet("/admin/alerts");
}

export function getAdminSystemHealth(): Promise<AdminSystemHealth> {
  return _adminGet("/admin/system-health");
}

export function listAdminUsers(search: string, status: AdminUserStatus): Promise<AdminUserList> {
  const params = new URLSearchParams({ status });
  if (search) params.set("search", search);
  return _adminGet(`/admin/users?${params.toString()}`);
}

export function getAdminUserDetail(userId: number): Promise<AdminUserDetail> {
  return _adminGet(`/admin/users/${userId}`);
}

// Grants or revokes independent admin-dashboard access — see
// AdminUserRow's own is_admin comment. Can't target your own account
// (the backend rejects it); AdminUserDetail.tsx only ever shows this
// button on someone else's page anyway.
export async function setAdminUserIsAdmin(userId: number, isAdmin: boolean): Promise<AdminUserDetail> {
  const res = await fetch(`/api/backend/admin/users/${userId}/admin`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_admin: isAdmin }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.detail ?? requestFailed(res.status));
  }
  return res.json();
}

// Hard-deletes an account with zero linked data — see
// AdminUserDetail.delete_blockers above. The backend refuses (409,
// with the specific reasons) any account with a linked owner, league
// membership, or other real history; this is only ever a cleanup
// path for abandoned/duplicate signups, never a general offboarding
// tool.
export async function deleteAdminUser(userId: number): Promise<void> {
  const res = await fetch(`/api/backend/admin/users/${userId}`, { method: "DELETE" });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    const blockers = data?.detail?.blockers as string[] | undefined;
    throw new Error(blockers?.length ? blockers.join("; ") : (data?.detail ?? requestFailed(res.status)));
  }
}

export function listAdminLeagues(days = 7): Promise<AdminLeagueList> {
  return _adminGet(`/admin/leagues?days=${days}`);
}

export function getAdminLeagueDetail(leagueId: number, days = 7): Promise<AdminLeagueDetail> {
  return _adminGet(`/admin/leagues/${leagueId}?days=${days}`);
}

// Fire-and-forget — called from lib/analyticsEvents.ts's trackEvent
// wrapper (PageViewTracker.tsx on every route change, plus the small
// curated set of feature-event call sites). Never throws: a failed
// tracking call is background telemetry, not something a real visitor
// should ever see surface as an error.
export async function trackAnalyticsEvent(body: {
  session_id: string;
  event_name: string;
  event_type: "page_view" | "feature";
  route?: string | null;
  league_id?: number | null;
  metadata?: Record<string, unknown>;
  device_type?: string | null;
  platform?: string | null;
}): Promise<void> {
  try {
    await fetch("/api/backend/admin/track", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    // best-effort only
  }
}


// Every rule the league scores (League → Scoring). Null when signed out
// or not in a league.
export async function getScoringCatalogServer(sessionCookie: string | undefined): Promise<ScoringCatalog | null> {
  return getServerOrNull<ScoringCatalog>("/league/scoring-catalog", sessionCookie);
}

// GET /admin/taps (2026-10-22): what members tap and change, and who.
export type AdminTapTarget = {
  target: string;
  taps: number;
  unique_people: number;
  people: { owner_id: number; display_name: string; taps: number; last_at: string }[];
};
export type AdminTapPerson = {
  owner_id: number;
  display_name: string;
  taps: number;
  views: number;
  top_taps: { target: string; taps: number }[];
  top_screens: { screen: string; views: number }[];
};
export type AdminTaps = { window_days: number; total_taps: number; targets: AdminTapTarget[]; people: AdminTapPerson[] };

export async function getAdminTapsServer(sessionCookie: string | undefined, days: number): Promise<AdminTaps | null> {
  return getServer<AdminTaps>(`/admin/taps?days=${days}`, sessionCookie).catch(() => null);
}

// Admin inbox (2026-10-28): what needs a person, with who claimed each
// item so two admins don't both chase it (backend app/queries/admin_inbox.py).
export type AdminInboxKind = "error" | "crash" | "feedback" | "waitlist" | "join" | "league";
export type AdminInboxItem = {
  kind: AdminInboxKind;
  ref: string;
  title: string;
  detail: string;
  at: string;
  link: { screen: "error" | "crashes" | "feedback" | "waitlist" | "league"; id?: string; image_url?: string | null };
  done: boolean;
  claimed_by: { user_id: number; name: string } | null;
  done_by: string | null;
};
export type AdminInbox = { me: number; items: AdminInboxItem[] };

export async function getAdminInboxServer(sessionCookie: string | undefined): Promise<AdminInbox | null> {
  return getServer<AdminInbox>("/admin/inbox", sessionCookie).catch(() => null);
}

export function getAdminInbox(): Promise<AdminInbox> {
  return _adminGet("/admin/inbox");
}

export function claimInboxItem(kind: AdminInboxKind, ref: string, mine: boolean) {
  return sendJson<{ ok: true }>(mine ? "/admin/inbox/claim" : "/admin/inbox/unclaim", "POST", { kind, ref });
}

export function setInboxItemDone(kind: AdminInboxKind, ref: string, done: boolean) {
  return sendJson<{ ok: true }>("/admin/inbox/done", "POST", { kind, ref, done });
}

// One of AdminJobs.tsx's JOBS (ESPN sync, weekly scoring, players, projections).
export function runAdminJob(path: string) {
  return sendJson<Record<string, unknown>>(path, "POST");
}

// Admin > AI Costs (GET /admin/ai-usage).
export type AdminAiUsage = {
  days: number;
  since: string | null;
  total_cost: number;
  calls: number;
  per_league_per_week: number | null;
  by_feature: { feature: string; calls: number; input_tokens: number; output_tokens: number; cost: number }[];
  by_league: { league_id: number | null; name: string; calls: number; cost: number }[];
};

export async function getAdminAiUsageServer(sessionCookie: string | undefined, days = 30): Promise<AdminAiUsage | null> {
  return getServer<AdminAiUsage>(`/admin/ai-usage?days=${days}`, sessionCookie).catch(() => null);
}

export function getAdminAiUsage(days = 7): Promise<AdminAiUsage> {
  return _adminGet(`/admin/ai-usage?days=${days}`);
}

export async function getAdminBadgesServer(sessionCookie: string | undefined): Promise<AdminBadges | null> {
  return getServer<AdminBadges>("/admin/badges", sessionCookie).catch(() => null);
}
