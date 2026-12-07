// Mirrors mobile/src/lib/analyticsTypes.ts.
// Season analytics (2026-12-07): GET /seasons/{season}/analytics and
// GET /analytics/career — backend/app/domain/season_analytics.py and
// season_extras.py. A section a season has no data for is null.

export type PositionRow = { position: string; points: number; share: number | null; league_avg: number; vs_league: number; rank: number };
export type FlexSlot = { slot: string; starts: number; points: number; per_start: number | null; by_position: { position: string; starts: number; points: number }[] };
export type GutCall = { week: number; net: number; started: string[]; over: string[] };
export type Record3 = { wins: number; losses: number; ties: number };
export type RoundPick = { round: number; pick: number; name: string | null; position: string | null; is_keeper: boolean; points: number; starts: number; vs_round: number | null };
export type Pickup = { name: string | null; position: string | null; points: number; starts: number };

export type TeamAnalytics = {
  team_id: number;
  team_name: string;
  owner_id: number;
  owner_name: string | null;
  carried_by: string | null;
  positions: PositionRow[];
  ranks: Record<string, number>;
  lineup: {
    points: number;
    best_possible: number;
    efficiency: number | null;
    left_on_bench: number;
    perfect_weeks: number;
    weeks: number;
    worst_week: { week: number; left: number } | null;
    bench_losses: { week: number; score: number; best: number; opp_score: number }[];
  } | null;
  flex: FlexSlot[];
  players: {
    top_starters: { name: string; position: string | null; points: number; starts: number; share: number | null }[];
    should_have_started: { name: string; position: string | null; points: number; weeks: number } | null;
  };
  luck: { record: Record3 | null; all_play: (Record3 & { pct: number }) | null; wins_above_expected: number | null };
  weekly: { average: number; spread: number; best: number; worst: number; games: number } | null;
  schedule: { own: Record3 & { team_id: number }; best: Record3 & { team_id: number }; worst: Record3 & { team_id: number }; better_schedules: number; by_schedule: (Record3 & { team_id: number })[] } | null;
  gut: { calls: number; weeks: number; net: number; won: number; lost: number; best: GutCall | null; worst: GutCall | null } | null;
  dead_starts: { count: number; points_lost: number; players: { week: number; name: string; lost: number }[] } | null;
  close_games: { wins: number; losses: number };
  nfl_teams: { teams: number; top: { team: string; points: number; share: number | null }[] } | null;
  touchdowns: { td_points: number; share: number; touchdowns: number } | null;
  dna: {
    points: Record<'draft' | 'pickup' | 'trade' | 'unrecorded', number>;
    share: Record<'draft' | 'pickup' | 'trade' | 'unrecorded', number | null>;
    drafted: number;
    still_rostered: number;
    last_week: number | null;
  } | null;
  draft: {
    points: number;
    hits: number;
    picks: number;
    rank?: number;
    best: RoundPick | null;
    bust: RoundPick | null;
    keepers: RoundPick[];
    by_round: RoundPick[];
  } | null;
  waivers: { adds: number; drops: number; became_starters: number; points: number; best: Pickup | null; faab_spent: number | null; points_per_dollar: number | null } | null;
  trades: { trades: number; net: number } | null;
};

export type TradeSide = { team_id: number; got: { name: string | null; position: string | null; points: number }[]; points: number; net: number };

export type SeasonAnalytics = {
  season: number;
  league_id: number;
  source: string;
  season_complete: boolean;
  weeks: number[];
  positions: string[];
  league_avg: Record<string, number>;
  flex_slots: string[];
  teams: TeamAnalytics[];
  trades: { week: number | null; sides: TradeSide[]; winner: number | null }[];
  highlights: { title: string; team_id: number; team_name: string; line: string }[];
  data_check: { team_weeks: number; with_lineup: number; matches_scoreboard: number };
};

export type CareerSeason = {
  season: number;
  team_name: string;
  record: Record3;
  points_rank: number | null;
  carried_by: string | null;
  efficiency: number | null;
  luck: number | null;
  draft_rank: number | null;
  pickup_share: number | null;
  finish: number | null;
  champion: boolean;
};

export type CareerManager = {
  owner_id: number;
  name: string | null;
  seasons: CareerSeason[];
  record: Record3;
  all_play_pct: number | null;
  points_per_game: number | null;
  titles: number;
  avg_efficiency: number | null;
  career_luck: number | null;
  usually_carried_by: string | null;
  head_to_head: (Record3 & { owner_id: number; name: string | null })[];
  owns: (Record3 & { owner_id: number; name: string | null }) | null;
  owned_by: (Record3 & { owner_id: number; name: string | null }) | null;
};

export type CareerAnalytics = { league_id: number; seasons: number[]; managers: CareerManager[] };
