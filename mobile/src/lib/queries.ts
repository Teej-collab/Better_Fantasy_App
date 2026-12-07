import AsyncStorage from '@react-native-async-storage/async-storage';
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import {
  focusManager,
  QueryClient,
  useMutation,
  useQuery,
  type DefaultError,
  type QueryKey,
  type UseQueryOptions,
  type UseQueryResult,
} from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Alert, AppState } from 'react-native';

import { trackTap } from '@/lib/analytics';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useScreenFocused } from '@/lib/screenFocus';
import type { MyTeam, RosterEntry, TrendingKind, TrendingSource, TrendingWindow, WeeklyAwards } from '@/lib/types';
import { applyChange } from '@/lib/lineupMoves';

// This is the main reason the native app feels faster than the web one:
// every screen renders the last data it saw immediately (saved on the
// phone between launches), then refreshes in the background.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Keep cached data around long enough to survive app restarts.
      gcTime: 1000 * 60 * 60 * 24,
      retry: 1,
    },
    // A save made while offline fails straight away with the offline
    // message, instead of being held and fired whenever the connection
    // returns (a lineup change landing minutes later would surprise).
    mutations: { networkMode: 'always' },
  },
});

export const queryPersister = createAsyncStoragePersister({ storage: AsyncStorage });

// React Query only knows about browser tabs out of the box. Tell it when
// the app is on screen, so live refetch timers pause in the background
// (battery) and stale screens refresh the moment you come back.
focusManager.setEventListener((setFocused) => {
  const sub = AppState.addEventListener('change', (state) => setFocused(state === 'active'));
  return () => sub.remove();
});

// Every query that refreshes on a timer goes through this. The timer
// runs only while the query's screen is the one you're looking at
// (lib/screenFocus.tsx): native tabs keep every visited tab mounted and
// a pushed screen keeps the ones under it mounted, so otherwise every
// one of them kept polling out of sight. Coming back to a screen whose
// data is older than its refresh beat refetches straight away, so it's
// never staler on return than when everything polled all the time.
function useLiveQuery<TQueryFnData = unknown, TError = DefaultError, TData = TQueryFnData, TQueryKey extends QueryKey = QueryKey>(
  options: UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
): UseQueryResult<TData, TError> {
  const focused = useScreenFocused();
  const { refetchInterval } = options;
  const result = useQuery({ ...options, refetchInterval: focused ? refetchInterval : false });
  const wasFocused = useRef(focused);
  useEffect(() => {
    const cameBack = focused && !wasFocused.current;
    wasFocused.current = focused;
    if (!cameBack || !refetchInterval || options.enabled === false || result.dataUpdatedAt === 0) return;
    let beat: number | false | undefined;
    if (typeof refetchInterval === 'function') {
      const query = queryClient.getQueryCache().find({ queryKey: options.queryKey, exact: true });
      beat = query ? refetchInterval(query as unknown as Parameters<typeof refetchInterval>[0]) : false;
    } else {
      beat = refetchInterval;
    }
    if (beat && Date.now() - result.dataUpdatedAt >= beat) void result.refetch();
  });
  return result;
}

// While any NFL game is in progress, scores refetch on this beat — the
// same 15 s the web's GameDayRefresher uses for its client data.
const LIVE_REFRESH_MS = 15_000;

export function useNflScoreboard() {
  return useLiveQuery({
    queryKey: ['nfl-scoreboard'],
    queryFn: async () => (await api.nflScoreboard()).games,
    // Faster during games so a kickoff flips everything live quickly.
    refetchInterval: (query) => (query.state.data?.some((g) => g.state === 'in') ? 30_000 : 5 * 60_000),
  });
}

// Same test as the web's isNflGameLive (frontend/src/lib/api.ts).
export function useIsGameLive(): boolean {
  return useNflScoreboard().data?.some((g) => g.state === 'in') ?? false;
}

function useLiveRefetchInterval(): number | false {
  return useIsGameLive() ? LIVE_REFRESH_MS : false;
}

// Latest synced season + its current week. Week is null in preseason;
// ESPN reports 0 then, same fallback to week 1 as the web app's
// resolveWeek (frontend/src/lib/api.ts).
export function useSeasonWeek() {
  return useQuery({
    queryKey: ['season-week'],
    queryFn: async () => {
      const { seasons } = await api.seasons();
      if (seasons.length === 0) return { season: null, week: null };
      const season = Math.max(...seasons);
      const { current_week } = await api.currentWeek(season);
      return { season, week: current_week && current_week >= 1 ? current_week : 1 };
    },
  });
}

export function useMyWeek() {
  const refetchInterval = useLiveRefetchInterval();
  return useLiveQuery({ queryKey: ['my-week'], queryFn: api.myWeek, refetchInterval });
}

export function useMatchupContext(season: number | null, week: number | null) {
  const refetchInterval = useLiveRefetchInterval();
  return useLiveQuery({
    refetchInterval,
    queryKey: ['matchup-context', season, week],
    queryFn: () => api.matchupContext(season!, week!),
    enabled: season !== null && week !== null,
  });
}

export function useSchedule(season: number | null) {
  return useQuery({
    queryKey: ['schedule', season],
    queryFn: () => api.schedule(season!),
    enabled: season !== null,
  });
}

export function useStandings(season: number | null) {
  return useQuery({
    queryKey: ['standings', season],
    queryFn: () => api.standings(season!),
    enabled: season !== null,
  });
}

export function useMatchup(matchupId: number) {
  const refetchInterval = useLiveRefetchInterval();
  return useLiveQuery({ queryKey: ['matchup', matchupId], queryFn: () => api.matchup(matchupId), refetchInterval });
}

// No week (or null) is the live, editable lineup under ['my-team'], the
// key every lineup move updates; any other week is a read-only view
// under ['my-team', week] (still cleared by invalidating ['my-team']).
export function useMyTeam(week?: number | null) {
  const refetchInterval = useLiveRefetchInterval();
  return useLiveQuery({
    queryKey: week ? ['my-team', week] : ['my-team'],
    queryFn: () => api.myTeam(week),
    refetchInterval,
    placeholderData: week ? (previous) => previous : undefined,
  });
}

// A move/swap response leaves every GET /me/team-only field (points,
// matchup, kickoff, projection) empty. Replacing the roster with it
// wholesale blanked all of that on the web (2026-09-23 report), so keep
// each player's full entry and take only the new lineup_slot.
function applyLineupSlots(prev: RosterEntry[], next: RosterEntry[]): RosterEntry[] {
  const prevById = new Map(prev.map((e) => [e.player_id, e]));
  return next.map((e) => {
    const full = prevById.get(e.player_id);
    return full ? { ...full, lineup_slot: e.lineup_slot } : e;
  });
}

export type LineupChange =
  | { kind: 'move'; player: RosterEntry; toSlot: string }
  | { kind: 'swap'; player: RosterEntry; other: RosterEntry };

export function useLineupChange() {
  return useMutation({
    mutationFn: (change: LineupChange) =>
      change.kind === 'move'
        ? api.moveLineup(change.player.player_id, change.toSlot)
        : api.swapLineup(change.player.player_id, change.other.player_id),
    // The lineup changes on screen at once (players slide into place) and
    // goes back if the server says no.
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey: ['my-team'], exact: true });
      const before = queryClient.getQueryData<MyTeam>(['my-team']);
      if (before) queryClient.setQueryData<MyTeam>(['my-team'], { ...before, roster: applyChange(before.roster, change) });
      return { before };
    },
    onError: (_error, _change, context) => {
      if (context?.before) queryClient.setQueryData<MyTeam>(['my-team'], context.before);
    },
    onSuccess: ({ roster }) => {
      queryClient.setQueryData<MyTeam>(['my-team'], (prev) =>
        prev ? { ...prev, roster: applyLineupSlots(prev.roster, roster) } : prev,
      );
      // Starters feed the home card's projections.
      void queryClient.invalidateQueries({ queryKey: ['my-week'] });
    },
  });
}

// `enabled` is false while signed out (the app root asks for it either way).
export function useMe(enabled = true) {
  return useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 5 * 60_000, enabled });
}

export function useChatConversations() {
  return useQuery({ queryKey: ['chat-conversations'], queryFn: async () => (await api.chatConversations()).conversations });
}

// The newest page. Older pages are prepended by the chat screen, and
// live messages appended by lib/chatSocket.tsx, both straight into
// this same cache entry.
export function useChatMessages(conversationId: number) {
  return useQuery({
    queryKey: ['chat-messages', conversationId],
    queryFn: async () => (await api.chatMessages(conversationId)).messages,
  });
}

export function useTrendingPlayers(kind: TrendingKind, window: TrendingWindow, source: TrendingSource, position?: string) {
  return useQuery({
    queryKey: ['trending-players', kind, window, source, position ?? 'all'],
    queryFn: () => api.trendingPlayers(kind, window, source, position),
    placeholderData: (previous) => previous,
  });
}

export function useFreeAgents(position: string | undefined, search: string) {
  return useQuery({
    queryKey: ['free-agents', position ?? 'all', search],
    queryFn: async () => (await api.freeAgents(position, search || undefined)).players,
    // Keep the previous list on screen while a new filter loads.
    placeholderData: (previous) => previous,
  });
}

export function useWinProbHistory(season: number | null, matchupId: number | null) {
  const refetchInterval = useLiveRefetchInterval();
  return useLiveQuery({
    queryKey: ['win-prob-history', season, matchupId],
    queryFn: () => api.winProbHistory(season!, matchupId!),
    enabled: season !== null && matchupId !== null,
    refetchInterval,
  });
}

export function useWaiverClaims() {
  return useQuery({ queryKey: ['waiver-claims'], queryFn: api.waiverClaims });
}

// After any add, drop or claim: the roster, the free-agent pool and the
// claim list can all have changed.
export function invalidateRosterMoves() {
  void queryClient.invalidateQueries({ queryKey: ['my-team'] });
  void queryClient.invalidateQueries({ queryKey: ['free-agents'] });
  void queryClient.invalidateQueries({ queryKey: ['waiver-claims'] });
  void queryClient.invalidateQueries({ queryKey: ['my-week'] });
  // Who rosters the player.
  void queryClient.invalidateQueries({ queryKey: ['player-card'] });
}

// Asks first, then drops. Used from My Team (lineup sheet and the
// long-press menu) and the player page, like the website's player card.
export function confirmDropPlayer(player: { id: string; name: string }, onDone?: () => void) {
  Alert.alert(`Drop ${player.name}?`, 'They go back to free agency, on waivers for a day. Anyone can claim them.', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Drop',
      style: 'destructive',
      onPress: () => {
        api
          .dropPlayer(player.id)
          .then(({ roster }) => {
            queryClient.setQueryData<MyTeam>(['my-team'], (prev) =>
              prev ? { ...prev, roster: applyLineupSlots(prev.roster, roster) } : prev,
            );
            invalidateRosterMoves();
            void queryClient.invalidateQueries({ queryKey: ['league-activity'] });
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            onDone?.();
          })
          .catch((e: unknown) => {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
            Alert.alert("Couldn't drop that player", e instanceof Error ? e.message : 'Try again.');
          });
      },
    },
  ]);
}

export function usePlayerCard(sleeperPlayerId: string) {
  return useQuery({ queryKey: ['player-card', sleeperPlayerId], queryFn: () => api.playerCard(sleeperPlayerId) });
}

export function openPlayer(sleeperPlayerId: string | number | null | undefined) {
  if (sleeperPlayerId === null || sleeperPlayerId === undefined) return;
  trackTap('player.open');
  router.push({ pathname: '/player/[id]', params: { id: String(sleeperPlayerId) } });
}

export function useDraftState(enabled = true) {
  return useQuery({ queryKey: ['draft-state'], queryFn: api.draftState, enabled });
}

export function useDraftPool(position: string | undefined, search: string) {
  return useQuery({
    queryKey: ['draft-pool', position ?? 'all', search],
    queryFn: async () => (await api.draftPool(position, search || undefined)).players,
    placeholderData: (previous) => previous,
  });
}

export function useDraftQueue() {
  return useQuery({ queryKey: ['draft-queue'], queryFn: async () => (await api.draftQueue()).queue });
}

export function useGamecastGames() {
  const live = useIsGameLive();
  return useLiveQuery({
    queryKey: ['gamecast-games'],
    queryFn: async () => (await api.gamecastGames()).games,
    refetchInterval: live ? 60_000 : false,
  });
}

// The Gamecast id for a scoreboard game, matched by team pair — same
// as the web's findGamecastId (frontend/src/lib/gamecastApi.ts).
export function useGamecastIdFinder() {
  const games = useGamecastGames().data ?? [];
  return (home: string | null, away: string | null) =>
    home && away ? (games.find((g) => g.home_team.abbr === home && g.away_team.abbr === away)?.game_id ?? null) : null;
}

// Initial state; the Gamecast screen's socket (app/gamecast/[id].tsx) keeps
// this same cache entry current during the game.
export function useGamecastGame(gameId: string) {
  return useQuery({ queryKey: ['gamecast', gameId], queryFn: () => api.gamecastGame(gameId) });
}

// The full box score; refreshes on the live beat while the game is on.
export function useGamecastBoxScore(gameId: string, live: boolean) {
  return useLiveQuery({
    queryKey: ['gamecast-boxscore', gameId],
    queryFn: () => api.gamecastBoxScore(gameId),
    refetchInterval: live ? LIVE_REFRESH_MS : false,
  });
}

export function useFantasyImpact(gameId: string, live: boolean) {
  return useLiveQuery({
    queryKey: ['fantasy-impact', gameId],
    queryFn: () => api.fantasyImpact(gameId),
    refetchInterval: live ? LIVE_REFRESH_MS : false,
  });
}

// While live, re-asks on the 15s tick like the web's LastPlay: a play
// seconds old can come back before ESPN has attached its players, and a
// reviewed play can change.
export function usePlayFantasy(gameId: string, playId: string | null, live = false) {
  return useLiveQuery({
    queryKey: ['play-fantasy', gameId, playId],
    queryFn: async () => (await api.playFantasy(gameId, playId!)).players,
    enabled: playId !== null,
    staleTime: live ? 0 : Infinity,
    refetchInterval: live ? LIVE_REFRESH_MS : false,
  });
}

// ---- Home ----

export function usePreferences() {
  // Asked before the saved session loads, this only gets a 401.
  const signedIn = Boolean(useAuth().token);
  return useQuery({ queryKey: ['preferences'], queryFn: api.preferences, staleTime: 5 * 60_000, enabled: signedIn });
}

export function useActiveLeagueName() {
  return useQuery({
    queryKey: ['my-leagues'],
    queryFn: api.myLeagues,
    staleTime: 5 * 60_000,
    select: (d) => d.leagues.find((l) => l.id === d.active_league_id)?.name ?? null,
  });
}

// The active league's house rules (2026-10): the chug rule is off unless
// the commissioner turned it on, and goes by whatever name they gave it.
// The chug rule's name where a league hasn't named its own (2026-10-28);
// a commissioner can rename it in Commissioner Tools.
export const DEFAULT_CHUG_RULE_NAME = 'The Weekend Rule';

export function useHouseRules() {
  return useQuery({
    queryKey: ['my-leagues'],
    queryFn: api.myLeagues,
    staleTime: 5 * 60_000,
    select: (d) => {
      const league = d.leagues.find((l) => l.id === d.active_league_id);
      return { chugEnabled: Boolean(league?.chug_enabled), chugRuleName: league?.chug_rule_name || DEFAULT_CHUG_RULE_NAME };
    },
  });
}

function hasAwardsData(a: WeeklyAwards): boolean {
  return (
    !!a.game_of_the_week ||
    a.boom_leaders.length > 0 ||
    a.bust_leaders.length > 0 ||
    !!a.biggest_bench_crime ||
    !!a.overachiever ||
    !!a.meltdown ||
    !!a.clutch ||
    !!a.choke
  );
}

// This week's awards once it has any, else last week's — a fresh week
// has nothing to award until its games start, so the web keeps the
// week that just wrapped on screen until then (2026-09-15 ask).
export function useHomeAwards(season: number | null, week: number | null) {
  const refetchInterval = useLiveRefetchInterval();
  return useLiveQuery({
    queryKey: ['weekly-awards', season, week],
    enabled: season !== null && week !== null,
    refetchInterval,
    queryFn: async () => {
      const [current, previous] = await Promise.all([
        api.weeklyAwards(season!, week!),
        week! > 1 ? api.weeklyAwards(season!, week! - 1) : Promise.resolve(null),
      ]);
      if (hasAwardsData(current)) return { awards: current, week: week! };
      if (previous && hasAwardsData(previous)) return { awards: previous, week: week! - 1 };
      return null;
    },
  });
}

// The current week's recap once its games are final, else last week's
// (same pair of checks as the web home page).
export function useHomeRecap(season: number | null, week: number | null) {
  return useQuery({
    queryKey: ['weekly-recap', season, week],
    enabled: season !== null && week !== null,
    queryFn: async () => {
      const [current, previous] = await Promise.all([
        api.weeklyRecap(season!, week!),
        week! > 1 ? api.weeklyRecap(season!, week! - 1) : Promise.resolve({ narrative: null }),
      ]);
      if (current.narrative?.kind === 'recap') return { recap: current.narrative, week: week!, season: season! };
      if (previous.narrative?.kind === 'recap') return { recap: previous.narrative, week: week! - 1, season: season! };
      return null;
    },
  });
}

export function useLeagueTicker(season: number | null, week: number | null) {
  const refetchInterval = useLiveRefetchInterval();
  return useLiveQuery({
    queryKey: ['league-ticker', season, week],
    queryFn: async () => (await api.leagueTicker(season!, week!)).items,
    enabled: season !== null && week !== null,
    refetchInterval,
  });
}

export function useLatestPowerRankings(season: number | null) {
  return useQuery({
    queryKey: ['power-rankings-latest', season],
    queryFn: () => api.latestPowerRankings(season!),
    enabled: season !== null,
  });
}

export function useRivalries() {
  return useQuery({ queryKey: ['rivalries'], queryFn: async () => (await api.rivalries()).rivalries });
}

// Only once the draft is done — before that nobody owes a chug.
export function useChugDeadline(enabled: boolean) {
  return useQuery({ queryKey: ['chug-deadline'], queryFn: api.chugDeadline, enabled });
}

// season undefined = all-time (the Chug page's All-Time tab).
export function useChugFeed(season: number | null | undefined) {
  return useQuery({
    queryKey: ['chug-feed', season ?? 'all'],
    queryFn: async () => (await api.chugFeed(season ?? undefined)).chugs,
    enabled: season !== null,
  });
}

export function useLeagueActivity(season: number | null, limit?: number) {
  return useQuery({
    queryKey: ['league-activity', season, limit ?? 'all'],
    queryFn: async () => (await api.leagueActivity(season!, limit)).items,
    enabled: season !== null,
    placeholderData: (previous) => previous,
  });
}

export function useChugSeasons() {
  return useQuery({ queryKey: ['chug-seasons'], queryFn: async () => (await api.chugSeasons()).seasons });
}

export function useChugLeaderboard(season: number | undefined) {
  return useQuery({
    queryKey: ['chug-leaderboard', season ?? 'all'],
    queryFn: async () => (await api.chugLeaderboard(season)).leaderboard,
    placeholderData: (previous) => previous,
  });
}

// stat_category → points per unit, for the score breakdown.
export function useScoringRates(season: number) {
  return useQuery({
    queryKey: ['scoring-rules', season],
    queryFn: async () =>
      Object.fromEntries((await api.scoringRules(season)).rules.map((r) => [r.stat_category, r.points_per_unit])) as Record<
        string,
        number
      >,
    staleTime: 60 * 60_000,
  });
}

// ---- League section ----

export function useSeasons() {
  return useQuery({
    queryKey: ['seasons'],
    queryFn: async () => [...(await api.seasons()).seasons].sort((a, b) => b - a),
    staleTime: 60 * 60_000,
  });
}

export function useSeasonTeams(season: number | null) {
  return useQuery({
    queryKey: ['season-teams', season],
    queryFn: async () => (await api.seasonTeams(season!)).teams,
    enabled: season !== null,
  });
}

// Refreshes the league's suggestions on the backend each time it loads.
export function useRivalrySuggestions(leagueId: number | null) {
  return useQuery({
    queryKey: ['rivalrySuggestions', leagueId],
    queryFn: async () => (await api.rivalrySuggestions(leagueId!)).suggestions,
    enabled: leagueId !== null,
  });
}

export function usePolls(leagueId: number | null) {
  return useQuery({
    queryKey: ['polls', leagueId],
    queryFn: async () => (await api.polls(leagueId!)).polls,
    enabled: leagueId !== null,
  });
}

// The real bracket once it exists, else the projected first round.
export function usePlayoffs(season: number | null) {
  return useQuery({
    queryKey: ['playoffs', season],
    enabled: season !== null,
    queryFn: async () => {
      const { nodes } = await api.playoffBracket(season!);
      const projected = nodes.length === 0 ? (await api.projectedPlayoffs(season!)).matchups : null;
      return { nodes, projected };
    },
  });
}

// Simulated playoff chances (reality, or a What-If world `w`).
export function usePlayoffOdds(season: number | null, team?: number | null, w?: string) {
  return useQuery({
    queryKey: ['playoff-odds', season, team ?? null, w ?? ''],
    enabled: season !== null,
    queryFn: async () => (await api.playoffOdds(season!, team, w)).odds,
    staleTime: 5 * 60_000,
    placeholderData: (prev) => prev,
  });
}

// Everything the Bracket screen rebuilds the season from (bracketEngine.ts).
export function usePlayoffWorld(season: number | null) {
  return useQuery({
    queryKey: ['playoff-world', season],
    enabled: season !== null,
    queryFn: async () => (await api.playoffWorld(season!)).world,
    // Game day: the bracket's live scores and Your Path's results tick.
    refetchInterval: 60_000,
  });
}

// The Living Bracket's win chances (2026-12-01, backend playoff_live.py),
// only once the bracket is live; game day refreshes them every minute.
export function usePlayoffLive(season: number | null, live: boolean) {
  return useQuery({
    queryKey: ['playoff-live', season],
    enabled: season !== null && live,
    queryFn: () => api.playoffLive(season!),
    refetchInterval: 60_000,
  });
}

// Your Path's locks for one team (2026-12-01, backend playoff_paths.py).
export function usePlayoffPaths(season: number | null, team: number | null) {
  return useQuery({
    queryKey: ['playoff-paths', season, team],
    enabled: season !== null && team !== null,
    queryFn: () => api.playoffPaths(season!, team!),
    staleTime: 5 * 60_000,
  });
}

export function useWeekPowerRankings(season: number | null) {
  return useQuery({
    queryKey: ['power-rankings-week', season],
    enabled: season !== null,
    queryFn: async () => {
      const { week } = await api.latestPowerRankingsWeek(season!);
      if (week === null) return { week: null, rankings: [] };
      return { week, rankings: (await api.weekPowerRankings(season!, week)).rankings };
    },
  });
}

export function usePowerRankingsTrend(season: number | null) {
  return useQuery({
    queryKey: ['power-rankings-trend', season],
    queryFn: async () => (await api.powerRankingsTrend(season!)).teams,
    enabled: season !== null,
  });
}

export function useAllTimePowerRankings() {
  return useQuery({ queryKey: ['power-rankings-all-time'], queryFn: async () => (await api.allTimePowerRankings()).categories });
}

export function useSeasonAwards(season: number) {
  return useQuery({ queryKey: ['season-awards', season], queryFn: () => api.seasonAwards(season) });
}

export function useRecordBook() {
  return useQuery({ queryKey: ['record-book'], queryFn: async () => (await api.recordBook()).categories });
}

export function useAwardLeaderboards() {
  return useQuery({ queryKey: ['award-leaderboards'], queryFn: async () => (await api.awardLeaderboards()).categories });
}

export function usePunishmentWheel() {
  return useQuery({ queryKey: ['punishment-wheel'], queryFn: api.punishmentWheel });
}

export function useOwners() {
  return useQuery({ queryKey: ['owners'], queryFn: async () => (await api.owners()).owners });
}

// Each owner's profile picture (Settings > Team Logo, per league), by
// owner id: the faces on Standings, the header and the Your Week card.
export function useOwnerPhotos(): Map<number, string> {
  const owners = useOwners().data ?? [];
  return new Map(owners.filter((o) => o.logo_url).map((o) => [o.owner_id, o.logo_url!]));
}

export function useCareerProfile(ownerId: number) {
  return useQuery({ queryKey: ['career', ownerId], queryFn: () => api.careerProfile(ownerId) });
}

export function useOwnerBadges(ownerId: number) {
  return useQuery({ queryKey: ['owner-badges', ownerId], queryFn: () => api.ownerBadges(ownerId) });
}

export function useSeasonProfile(ownerId: number, season: number | null) {
  return useQuery({
    queryKey: ['season-profile', ownerId, season],
    queryFn: () => api.seasonProfile(ownerId, season!),
    enabled: season !== null,
  });
}

export function useOwnerDraftGrade(season: number | null, ownerId: number) {
  return useQuery({
    queryKey: ['owner-draft-grade', season, ownerId],
    queryFn: () => api.ownerDraftGrade(season!, ownerId),
    enabled: season !== null,
  });
}

// Season analytics (2026-12-07): computed live server-side from every
// finished week, so a few minutes stale is fine.
export function useSeasonAnalytics(season: number | null) {
  return useQuery({ queryKey: ['season-analytics', season], queryFn: () => api.seasonAnalytics(season!), enabled: season !== null, staleTime: 5 * 60_000 });
}

export function useCareerAnalytics(enabled = true) {
  return useQuery({ queryKey: ['career-analytics'], queryFn: api.careerAnalytics, enabled, staleTime: 10 * 60_000 });
}

export function useSeasonDraftGrades(season: number) {
  return useQuery({ queryKey: ['draft-grades', season], queryFn: () => api.seasonDraftGrades(season) });
}

export function useTeamDetail(teamId: number) {
  return useQuery({ queryKey: ['team', teamId], queryFn: () => api.team(teamId) });
}

export function useTeamRoster(teamId: number, week: number | null) {
  return useQuery({
    queryKey: ['team-roster', teamId, week],
    queryFn: async () => (await api.teamRoster(teamId, week!)).roster,
    enabled: week !== null,
    // Keep the last week on screen while stepping to the next.
    placeholderData: (previous) => previous,
  });
}

export function useTradeTeams() {
  return useQuery({ queryKey: ['trade-teams'], queryFn: async () => (await api.tradeTeams()).teams });
}

export function useTradeRoster(teamId: number | null) {
  return useQuery({
    queryKey: ['trade-roster', teamId],
    queryFn: async () => (await api.tradeRoster(teamId!)).roster,
    enabled: teamId !== null,
  });
}

export function useMyTrades() {
  return useQuery({ queryKey: ['my-trades'], queryFn: async () => (await api.myTrades()).trades });
}

export function useLeagueTrades() {
  return useQuery({ queryKey: ['league-trades'], queryFn: () => api.leagueTrades() });
}

export function useTradeBlock() {
  return useQuery({ queryKey: ['trade-block'], queryFn: async () => (await api.tradeBlock()).players });
}

export function useTradePartners() {
  return useQuery({ queryKey: ['trade-partners'], queryFn: async () => (await api.tradePartners()).teams });
}

export function useTradeEvaluation(tradeId: number | null) {
  return useQuery({
    queryKey: ['trade-evaluation', tradeId],
    queryFn: () => api.tradeEvaluation(tradeId!),
    enabled: tradeId !== null,
  });
}

// After any trade action: lists, the block, rosters it may have moved.
export function refreshTrades() {
  for (const key of ['my-trades', 'league-trades', 'trade-block', 'trade-roster', 'trade-evaluation']) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
}

export function useWarRoom() {
  return useQuery({ queryKey: ['war-room'], queryFn: api.warRoom });
}

export function useMyKeepers() {
  return useQuery({ queryKey: ['my-keepers'], queryFn: api.myKeepers });
}

export function useMySettings() {
  return useQuery({ queryKey: ['my-settings'], queryFn: api.mySettings });
}

export function useFeedbackList(enabled: boolean) {
  return useQuery({ queryKey: ['feedback'], queryFn: async () => (await api.feedback()).items, enabled });
}

export function useChatMembers() {
  return useQuery({ queryKey: ['chat-members'], queryFn: api.chatMembers });
}

// The Lounge lobby's games, ranked by your fantasy and bet stakes.
export function useLoungeLobby() {
  const refetchInterval = useLiveRefetchInterval();
  return useLiveQuery({ queryKey: ['lounge-lobby'], queryFn: api.loungeLobby, refetchInterval });
}

export function useWatchPartyRooms() {
  // Live dots and member counts change as people come and go.
  return useLiveQuery({ queryKey: ['watch-party-rooms'], queryFn: api.watchPartyRooms, refetchInterval: 30_000 });
}

export function useWatchPartyMembers(roomId: number) {
  return useQuery({ queryKey: ['watch-party-members', roomId], queryFn: () => api.watchPartyMembers(roomId) });
}

export function useLoungeRooms() {
  return useQuery({ queryKey: ['lounge-rooms'], queryFn: api.loungeRooms });
}

export function useLoungeInvites() {
  return useQuery({ queryKey: ['lounge-invites'], queryFn: api.loungeInvites });
}

export function useFriends() {
  return useQuery({ queryKey: ['friends'], queryFn: api.friends });
}

export function useMyUsername() {
  return useQuery({ queryKey: ['my-username'], queryFn: api.myUsername });
}

export function usePlayedWith() {
  return useQuery({ queryKey: ['played-with'], queryFn: api.playedWith });
}

// ---- Commissioner tools ----
export function useActiveLeague() {
  return useQuery({
    queryKey: ['leagues-mine'],
    queryFn: api.leaguesMine,
    select: (d) => d.leagues.find((l) => l.id === d.active_league_id) ?? null,
  });
}

export function useLeagueMembers(leagueId: number | undefined) {
  return useQuery({ queryKey: ['league-members', leagueId], queryFn: () => api.leagueMembers(leagueId!), enabled: leagueId !== undefined });
}

export function useLeagueTeams(leagueId: number | undefined) {
  return useQuery({ queryKey: ['league-teams', leagueId], queryFn: () => api.leagueTeams(leagueId!), enabled: leagueId !== undefined });
}

export function usePlayoffSettings() {
  return useQuery({ queryKey: ['playoff-settings'], queryFn: api.playoffSettings });
}

// Every rule the league scores, for League → Scoring (any member).
export function useScoringCatalog() {
  return useQuery({ queryKey: ['scoring-catalog'], queryFn: api.scoringCatalog });
}

export function useScoringRulesEditor() {
  return useQuery({ queryKey: ['scoring-rules-editor'], queryFn: api.scoringRulesEditor });
}

export function useKeeperRules() {
  return useQuery({ queryKey: ['keeper-rules'], queryFn: api.keeperRules });
}

export function useRosterSettings() {
  return useQuery({
    queryKey: ['roster-settings'],
    queryFn: async () => {
      const [slots, max] = await Promise.all([api.rosterSlots(), api.positionMax()]);
      return { slots, max };
    },
  });
}

export function useTradeSettings() {
  return useQuery({ queryKey: ['trade-settings'], queryFn: api.tradeSettings });
}

export function usePendingTrades() {
  return useQuery({ queryKey: ['pending-trades'], queryFn: api.pendingTrades });
}

// Commissioner Tools overhaul (2026-10-23). Every key starts with
// 'commish' so one invalidate refreshes the whole set after a change.
export function useCommishSummary() {
  return useQuery({ queryKey: ['commish', 'summary'], queryFn: api.commishSummary });
}

export function useCommishMembers() {
  return useQuery({ queryKey: ['commish', 'members'], queryFn: api.commishMembers });
}

export function useCommishCalendar() {
  return useQuery({ queryKey: ['commish', 'calendar'], queryFn: api.commishCalendar });
}

export function useCommishTrades() {
  return useQuery({ queryKey: ['commish', 'trades'], queryFn: api.commishTrades });
}

export function useCommishWaivers() {
  return useQuery({ queryKey: ['commish', 'waivers'], queryFn: api.commishWaivers });
}

export function useCommishAnnouncements() {
  return useQuery({ queryKey: ['commish', 'announcements'], queryFn: api.commishAnnouncements });
}

export function useCommishLog() {
  return useQuery({ queryKey: ['commish', 'log'], queryFn: api.commishLog });
}

export function useLeagueChanges() {
  return useQuery({ queryKey: ['league-changes'], queryFn: api.leagueChanges });
}

export function refreshCommish() {
  // Trades waiting on review count toward the app icon's number (lib/appBadge.ts).
  void queryClient.invalidateQueries({ queryKey: ['app-badge'] });
  return queryClient.invalidateQueries({ queryKey: ['commish'] });
}

export function useChatFilter() {
  return useQuery({ queryKey: ['chat-filter'], queryFn: api.chatFilter });
}

export function useEspnConnection() {
  return useQuery({ queryKey: ['espn-connection'], queryFn: api.espnConnection });
}

export function useLeagueSwitch() {
  return useQuery({ queryKey: ['league-switch'], queryFn: api.leagueSwitch });
}

export function useSleeperConnection() {
  return useQuery({ queryKey: ['sleeper-connection'], queryFn: api.sleeperConnection });
}

// ---- Bet tracking ----

// `poll`: keep checking even with nothing open (the Lounge, where a bet
// added on another device should show up mid-game).
export function useBets(poll = false) {
  return useLiveQuery({
    queryKey: ['bets'],
    queryFn: api.bets,
    // Open legs move with the games.
    refetchInterval: (q) => (poll || q.state.data?.bets.some((b) => b.status === 'open') ? 30_000 : false),
  });
}

export function useBetsInGame(eventId: string, live: boolean) {
  return useLiveQuery({
    queryKey: ['bets-in-game', eventId],
    queryFn: () => api.betsInGame(eventId),
    refetchInterval: live ? LIVE_REFRESH_MS : false,
  });
}

// League Bets: refreshes while anything in it is live. `poll`: always
// (the Lounge, where it used to stop if no one had a live bet when you
// walked in, so a league-mate's new bet never showed up).
export function useLeagueBets(poll = false) {
  return useLiveQuery({
    queryKey: ['league-bets'],
    queryFn: api.leagueBets,
    refetchInterval: (q) => (poll || (q.state.data?.enabled && q.state.data.sweat.alive > 0) ? 30_000 : false),
  });
}

export function useLeagueBetsBoard(range: 'season' | 'week', parlays: boolean) {
  return useQuery({ queryKey: ['league-bets-board', range, parlays], queryFn: () => api.leagueBetsBoard(range, parlays) });
}

export function useLeagueBetGames() {
  return useLiveQuery({
    queryKey: ['league-bet-games'],
    queryFn: api.leagueBetGames,
    refetchInterval: (q) => (q.state.data?.games.some((g) => g.game?.state === 'in') ? 30_000 : false),
  });
}

export function useLeagueBetGame(eventId: string) {
  return useLiveQuery({
    queryKey: ['league-bet-game', eventId],
    queryFn: () => api.leagueBetGame(eventId),
    refetchInterval: (q) => (q.state.data?.game?.state === 'in' ? LIVE_REFRESH_MS : false),
  });
}

export function useLeagueBetMember(userId: number) {
  return useQuery({ queryKey: ['league-bet-member', userId], queryFn: () => api.leagueBetMember(userId) });
}

export function useSharedBet(betId: number) {
  return useLiveQuery({
    queryKey: ['shared-bet', betId],
    queryFn: () => api.sharedBet(betId),
    retry: false,
    refetchInterval: (q) => (q.state.data?.status === 'open' ? 30_000 : false),
  });
}

export function useChugLedger(season: number | undefined) {
  return useQuery({ queryKey: ['chug-ledger', season], queryFn: () => api.chugLedger(season) });
}
