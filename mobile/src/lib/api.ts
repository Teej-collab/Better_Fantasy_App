import { Alert } from 'react-native';

import type * as A from '@/lib/adminTypes';
import type { CareerAnalytics, SeasonAnalytics } from '@/lib/analyticsTypes';
import type { PlayoffWorld } from '@/lib/bracketEngine';
import type { PathsResponse } from '@/lib/pathGuide';
import { initConnectivity, isNetworkFailure, reportReachable, reportUnreachable } from '@/lib/connectivity';
import type {
  AddFreeAgentResult,
  CommishAnnouncements,
  CommishCalendar,
  CommishChange,
  CommishMember,
  CommishSummary,
  CommishTradeReview,
  CommishWaivers,
  WaiverRules,
  Bet,
  BetLegStatus,
  BetReaction,
  BetStatus,
  ChatGif,
  ChatConversationMember,
  ChatMember,
  CommissionerAddResult,
  DraftBet,
  ParsedSlip,
  EspnConnectionStatus,
  ImportPreview,
  LeagueSwitchStatus,
  SleeperConnectionStatus,
  LeagueBoard,
  LeagueFeed,
  LeagueGame,
  LeagueGameSummary,
  LeagueInfo,
  LeagueMemberCard,
  LeaguePreview,
  LeagueMember,
  LeagueTeam,
  PlayerViewData,
  PlayerViewKey,
  PlayoffOdds,
  PlayoffSettings,
  ReactionCounts,
  ScoringRule,
  TradeReviewMode,
  TradeSettings,
  LoungeLobby,
  LoungeRoom,
  LoungeInvite,
  FriendsList,
  FriendPerson,
  PairedTv,
  FriendRelationship,
  WatchPartyRoomMember,
  WatchPartyRoomsResponse,
  FeedbackItem,
  MySettings,
  SundayMode,
  AllTimePowerCategory,
  AwardLeaderboardCategory,
  CareerProfile,
  DraftGrade,
  MockBoard,
  OffseasonState,
  Owner,
  PunishmentWheel,
  OwnerBadges,
  PlayoffBracketNode,
  Poll,
  RivalrySuggestion,
  PowerRankTrendTeam,
  ProjectedPlayoffMatchup,
  RecordCategory,
  SeasonAwards,
  SeasonProfile,
  Team,
  TeamDetail,
  Trade,
  TradeBlockPlayer,
  TradeEvaluation,
  TradePartner,
  TradePick,
  TradeRosterPlayer,
  KeeperCostMode,
  Kitty,
  KeeperRules,
  MyKeepers,
  WarRoom,
  ChugDeadline,
  ChugLedgerEvent,
  ScoringPreset,
  ChugLeaderboardRow,
  ChugUploadResult,
  ChugFeedEntry,
  LeagueActivityItem,
  LeagueTickerItem,
  OwnerPreferences,
  Rivalry,
  WeeklyAwards,
  WeeklyNarrative,
  WeekPowerRanking,
  ChatConversation,
  FreeAgent,
  ChatMessage,
  AnnouncementReceipts,
  DraftPick,
  DraftPoolPlayer,
  DraftState,
  FantasyImpact,
  GamecastBoxScore,
  GamecastGameSummary,
  LiveGame,
  Me,
  MyTeam,
  NflGame,
  PlayerCard,
  PlayFantasyPlayer,
  RosterEntry,
  RosterPlayer,
  StandingsRow,
  WaiverClaim,
  WaiverClaimsResponse,
  WinProbHistory,
  WeekMatchupContext,
  WeekMatchupContextItem,
  YourWeek,
  TrendingKind,
  TrendingPlayers,
  TrendingSource,
  TrendingWindow,
  InboxNotification,
  ChugsOwed,
  SeasonSchedule,
  LeagueNotificationLevel,
  TvCommand,
} from '@/lib/types';
import type { FormatOptions, LeagueFormat } from '@/lib/leagueFormat';
import type { PreviewPlayer, ScoringCatalog } from '@/lib/scoringCatalog';
import type { SurvivorBoard, SurvivorHub, SurvivorPlanner, SurvivorPoolDetail, SurvivorPoolInput } from '@/lib/survivorTypes';

// The production backend by default (mobile/.env). Point it at a local
// backend with a .env.local, e.g. EXPO_PUBLIC_API_BASE_URL=http://<your-mac>.local:8000.
export const API_BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
// The Next.js app, for the one route that lives there rather than on
// the backend: chat photo uploads (uploadChatImage below).
export const WEB_BASE_URL = process.env.EXPO_PUBLIC_WEB_BASE_URL ?? '';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    // The parsed JSON error body, for endpoints whose 409s carry a
    // machine-readable `error` code (e.g. roster_full, on_waivers).
    public body: Record<string, unknown> | null = null,
  ) {
    super(message);
  }
}

// Set by AuthProvider. The backend reads `Authorization: Bearer` the
// same as its session cookie (backend/app/auth/session.py's
// get_session_token), so no backend changes are needed for native.
let sessionToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setSessionToken(token: string | null) {
  sessionToken = token;
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  onUnauthorized = handler;
}

// Fire-and-forget POST for analytics and error reports: never throws,
// and a 401 here doesn't sign anyone out (that's request()'s job).
export function sendQuietly(path: string, body: unknown): void {
  fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
    },
    body: JSON.stringify(body),
  }).catch(() => {});
}

export function hasSessionToken(): boolean {
  return sessionToken !== null;
}

// The backend's own "your session is over" answers (every route's auth
// check and app/main.py's revocation check). Only these sign out.
const SESSION_ENDED = new Set(['Not signed in', 'Session expired or invalid']);

// A request that hasn't answered in this long fails with the offline
// message instead of spinning forever on a dead connection.
const REQUEST_TIMEOUT_MS = 20_000;
export const OFFLINE_MESSAGE = "You're offline — check your connection and try again.";

initConnectivity(`${API_BASE_URL}/health`);

// Every change someone makes (an add, a claim, a bet, a poll vote...) is
// counted in Admin > Taps as `do.<path>`, ids dropped, e.g. POST
// /me/team/waivers/claim -> do.me.team.waivers.claim (2026-10-22: see
// what gets used and by whom). lib/analytics.ts sets the listener, so
// this file needn't import it. Background writes are left out.
let actionListener: ((target: string) => void) | null = null;
export function setActionListener(fn: (target: string) => void): void {
  actionListener = fn;
}
// The trade builder's live value read (trades/evaluate) runs on every pick:
// not an action.
const AUTOMATIC = /^\/(auth|admin|push|chat\/conversations\/\d+\/read|trades\/evaluate)(\/|$)|\/(read|seen|presence|heartbeat|ticket)(\/|\?|$)/;
export function actionTarget(method: string, path: string): string | null {
  const bare = path.split('?')[0];
  if (AUTOMATIC.test(bare)) return null;
  const parts = bare
    .split('/')
    .filter((p) => p && !/\d/.test(p) && p.length <= 24)
    .map((p) => p.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^[_-]+|[_-]+$/g, ''))
    .filter(Boolean)
    .slice(0, 4);
  if (!parts.length) return null;
  const verb = method === 'DELETE' ? 'delete.' : method === 'PUT' || method === 'PATCH' ? 'edit.' : '';
  return `do.${verb}${parts.join('.')}`.slice(0, 64).replace(/[._-]+$/, '');
}

// What a server error with no message of its own says, instead of
// "Request failed (500)" (2026-10-27, a manager connecting ESPN).
const SERVER_TROUBLE = 'Something went wrong on our end. Try again in a minute.';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // The session this request went out with: only its own 401 means it
  // expired (see below).
  const sentToken = sessionToken;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      signal: init?.signal ?? controller.signal,
      headers: {
        Accept: 'application/json',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(sentToken ? { Authorization: `Bearer ${sentToken}` } : {}),
        ...init?.headers,
      },
    });
  } catch (e) {
    if (controller.signal.aborted && !init?.signal) throw new ApiError(0, "The server didn't answer. Try again in a moment.");
    if (isNetworkFailure(e)) {
      reportUnreachable();
      // status 0: never reached the server.
      throw new ApiError(0, OFFLINE_MESSAGE);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
  reportReachable();
  // Signs out only when the session this phone still holds was turned
  // away. A request that went out before the saved session finished
  // loading has no token, and its 401 used to erase that session as
  // soon as it loaded: Niko kept having to sign in again (2026-10-12).
  if (!res.ok) {
    let detail = res.status >= 500 ? SERVER_TROUBLE : `Request failed (${res.status})`;
    let body: Record<string, unknown> | null = null;
    try {
      body = await res.json();
      if (typeof body?.detail === 'string') detail = body.detail;
    } catch {
      // Not JSON; keep the status message.
    }
    // And only when the server says the session itself is the problem:
    // a 401 for anything else (a wrong room password, a used sign-in
    // link) used to sign the phone out too (2026-10-14).
    if (res.status === 401 && sentToken !== null && sentToken === sessionToken && SESSION_ENDED.has(detail)) onUnauthorized?.();
    // A birthday under 13 locks the account for good (backend
    // app/routers/auth.py's about_you): say why, once, and sign out.
    if (res.status === 403 && detail === 'under_13' && sentToken !== null && sentToken === sessionToken) {
      sessionToken = null;
      onUnauthorized?.();
      Alert.alert('You need to be 13 or older', 'Sorry, you have to be at least 13 to use The Weekend.');
    }
    throw new ApiError(res.status, detail, body);
  }
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && actionListener) {
    const target = actionTarget(method, path);
    if (target) actionListener(target);
  }
  // 204 No Content (logout, account deletion, some settings writes).
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

// What a share link points at (backend app/routers/share.py).
export type ShareRef = {
  kind: 'matchup' | 'recap' | 'standings' | 'power' | 'awards' | 'champion' | 'season_awards' | 'chug' | 'bet' | 'trade' | 'wheel' | 'invite' | 'player' | 'whatif' | 'survivor' | 'bracket' | 'path';
  matchup_id?: number;
  season?: number;
  week?: number;
  chug_id?: number;
  bet_id?: number;
  trade_id?: number;
  game_id?: string;
  player_id?: string;
  // A What-If world (2026-11-23): its encoded scenario and how it ends
  // for one team, as simulated on this phone.
  scenario?: string;
  team_id?: number;
  record?: string;
  seed?: number;
  place?: number | null;
  pool_id?: number;
  path?: number;
  goal?: 'playoffs' | 'bye' | 'top_seed';
};

export type ReportReason = 'harassment' | 'hate' | 'sexual' | 'spam' | 'other';

export const api = {
  me: () => request<Me>('/auth/me'),
  // Birthday (first time only) and gender (components/AboutYou.tsx, Settings).
  aboutYou: (body: { birthdate?: string; gender: 'male' | 'female' | null }) =>
    request<{ ok: boolean }>('/auth/about-you', { method: 'PUT', body: JSON.stringify(body) }),
  // "Played here before with Discord?" (2026-10): a ticket naming this
  // account for the Discord sign-in, then the confirmation that moves this
  // login onto the original account and returns its session.
  discordLinkTicket: () => request<{ ticket: string }>('/auth/link/discord-ticket', { method: 'POST' }),
  confirmDiscordLink: (ticket: string) =>
    request<{ token: string }>('/auth/link/confirm', { method: 'POST', body: JSON.stringify({ ticket }) }),
  redeemNativeTicket: (ticket: string) =>
    request<{ token: string }>('/auth/native/redeem', { method: 'POST', body: JSON.stringify({ ticket }) }),
  // A fresh 30-day session for the current one (lib/auth.tsx keeps it rolling).
  refreshSession: () => request<{ token: string; expires_in: number }>('/auth/refresh', { method: 'POST', body: '{}' }),
  // Sign in with Apple: the identity token from the system sheet, which
  // the backend verifies with Apple (backend/app/auth/apple_signin.py).
  // authorizationCode lets the backend revoke the Apple sign-in if the
  // account is ever deleted.
  appleSignIn: (identityToken: string, fullName: string | null, authorizationCode: string | null) =>
    request<{ token: string }>('/auth/apple/native', {
      method: 'POST',
      body: JSON.stringify({ identity_token: identityToken, full_name: fullName, authorization_code: authorizationCode }),
    }),
  // This phone's APNs token, for real push (backend/app/routers/push.py).
  registerNativePush: (body: { device_id: string; platform: 'ios' | 'android'; push_token: string; app_version: string | null; os_version: string | null }) =>
    request<{ id: number; active: boolean }>('/push/native/register', { method: 'POST', body: JSON.stringify(body) }),
  // Live Activity tokens (the lock-screen score): 'activity' for a running
  // one, 'start' for the device's push-to-start token.
  registerLiveActivityToken: (body: {
    kind: 'activity' | 'start';
    token: string;
    device_id: string;
    activity_id?: string;
    matchup_id?: number;
    // The league this activity follows: one runs per league (2026-12-15).
    league_id?: number;
    // The phone's widgets folder, where team logos are saved (lib/widgetAssets.ts).
    asset_dir?: string;
  }) =>
    // league_id/matchup_id come back for an activity: what the backend
    // decided it follows (a remotely started one can't say for itself).
    request<{ ok: boolean; league_id?: number; matchup_id?: number | null }>('/push/live-activity', { method: 'POST', body: JSON.stringify(body) }),
  endLiveActivity: (body: { activity_id?: string; device_id?: string }) =>
    request<{ ok: boolean }>('/push/live-activity/end', { method: 'POST', body: JSON.stringify(body) }),
  unregisterNativePush: (deviceId: string) =>
    request<void>(`/push/native/register/${encodeURIComponent(deviceId)}`, { method: 'DELETE' }),
  seasons: () => request<{ seasons: number[] }>('/seasons'),
  currentWeek: (season: number) =>
    request<{ season: number; current_week: number | null }>(`/seasons/${season}/current-week`),
  myWeek: () => request<YourWeek>('/me/week'),
  // Your Week in every league you're in, for one Live Activity per league.
  // following: which league each of your Live Activities shows (activity id → league id).
  myWeeks: () =>
    request<{ leagues: { league_id: number; league_name: string; week: YourWeek }[]; following?: Record<string, number> }>('/me/weeks'),
  preferences: () => request<OwnerPreferences>('/settings/preferences'),
  updatePreferences: (patch: Partial<OwnerPreferences>) =>
    request<OwnerPreferences>('/settings/preferences', { method: 'PUT', body: JSON.stringify(patch) }),
  applySundayMode: (preset: SundayMode) =>
    request<OwnerPreferences>('/settings/preferences/sunday-mode', { method: 'POST', body: JSON.stringify({ preset }) }),
  mySettings: () => request<MySettings>('/settings/me'),
  updateDisplayName: (displayName: string) =>
    request<void>('/settings/display-name', { method: 'PUT', body: JSON.stringify({ display_name: displayName }) }),
  resetDisplayName: () => request<void>('/settings/display-name/reset', { method: 'POST' }),
  updateTeamName: (teamName: string) =>
    request<void>('/settings/team-name', { method: 'PUT', body: JSON.stringify({ team_name: teamName }) }),
  resetTeamName: () => request<void>('/settings/team-name/reset', { method: 'POST' }),
  updateChatColor: (chatColor: string | null) =>
    request<void>('/settings/chat-color', { method: 'PUT', body: JSON.stringify({ chat_color: chatColor }) }),
  updateLogo: (logoUrl: string | null) =>
    request<void>('/settings/logo', { method: 'PUT', body: JSON.stringify({ logo_url: logoUrl }) }),
  // Bumps the account's token_version, so every session (web too) ends.
  logout: () => request<void>('/auth/logout', { method: 'POST' }),
  deleteAccount: () => request<void>('/auth/me', { method: 'DELETE' }),
  submitFeedback: (message: string, imageUrl: string | null) =>
    request<void>('/feedback', { method: 'POST', body: JSON.stringify({ message, page_url: 'native-app', image_url: imageUrl }) }),
  // Commissioner only.
  feedback: () => request<{ items: FeedbackItem[] }>('/feedback'),
  myLeagues: () =>
    request<{ leagues: LeagueInfo[]; active_league_id: number | null }>('/leagues/mine'),
  weeklyAwards: (season: number, week: number) => request<WeeklyAwards>(`/seasons/${season}/weeks/${week}/awards`),
  weeklyRecap: (season: number, week: number) =>
    request<{ narrative: WeeklyNarrative | null }>(`/seasons/${season}/weeks/${week}/recap`),
  // Commissioner only: writes the week's recap (and any missing matchup
  // stories). `force` rewrites one that already exists — the web's
  // Regenerate (frontend/src/lib/api.ts generateWeeklyRecap).
  generateWeeklyRecap: (season: number, week: number, force: boolean) =>
    request<{ status: 'generated' | 'not_eligible' | 'not_configured' | 'no_matchups' }>(
      `/seasons/${season}/weeks/${week}/recap/generate${force ? '?force=true' : ''}`,
      { method: 'POST' },
    ),
  leagueTicker: (season: number, week: number) =>
    request<{ items: LeagueTickerItem[] }>(`/seasons/${season}/weeks/${week}/ticker`),
  // The most recent locked week, not the one in progress.
  latestPowerRankings: async (season: number) => {
    const { week } = await request<{ week: number | null }>(`/seasons/${season}/power-rankings/latest-week`);
    if (week === null) return { week: null, rankings: [] as WeekPowerRanking[] };
    const { rankings } = await request<{ rankings: WeekPowerRanking[] }>(
      `/seasons/${season}/weeks/${week}/power-rankings`,
    );
    return { week, rankings };
  },
  rivalries: () => request<{ rivalries: Rivalry[] }>('/rivalries'),
  seasonTeams: (season: number) => request<{ teams: Team[] }>(`/seasons/${season}/teams`),
  polls: (leagueId: number) => request<{ polls: Poll[] }>(`/leagues/${leagueId}/polls`),
  votePoll: (leagueId: number, pollId: number, optionIndex: number) =>
    request<Poll>(`/leagues/${leagueId}/polls/${pollId}/vote`, { method: 'POST', body: JSON.stringify({ option_index: optionIndex }) }),
  playoffBracket: (season: number) => request<{ nodes: PlayoffBracketNode[] }>(`/seasons/${season}/playoffs/bracket`),
  // The bracket screens' and What-If engine's data (lib/bracketEngine.ts).
  playoffWorld: (season: number) => request<{ world: PlayoffWorld | null }>(`/seasons/${season}/playoffs/world`),
  // The Living Bracket: live playoff games' chance that team A advances.
  playoffLive: (season: number) => request<{ week: number | null; games: Record<string, number> }>(`/seasons/${season}/playoffs/live`),
  // Your Path's locks: every way a team gets in this week (lib/pathGuide.ts).
  playoffPaths: (season: number, team: number) => request<PathsResponse>(`/seasons/${season}/playoffs/paths?team=${team}`),
  // Playoff chances — reality, or a What-If world (w, the share format);
  // with team, that team's paths too.
  playoffOdds: (season: number, team?: number | null, w?: string) =>
    request<{ odds: PlayoffOdds | null }>(
      `/seasons/${season}/playoffs/odds?${[team ? `team=${team}` : '', w ? `w=${encodeURIComponent(w)}` : ''].filter(Boolean).join('&')}`,
    ),
  // Posts a message to the active league's chat (sharing a What-If).
  // A public link to a designed share card (components/ShareSheet.tsx).
  createShareLink: (ref: ShareRef) => request<{ token: string }>('/share', { method: 'POST', body: JSON.stringify(ref) }),
  // Public: what a share link shows and what it points at (app/s/[token].tsx).
  sharedCard: (token: string) =>
    request<{
      kind: string;
      league_name: string;
      league_id: number;
      ref: Record<string, string | number>;
      // Only what the app's link screen reads; a scenario guide's paths and names.
      card: { invite_code?: string; join_code?: string; path?: number | null; win?: { paths: unknown[] } | null; names?: string[]; team?: number };
    }>(
      `/share/${encodeURIComponent(token)}`,
    ),
  shareToLeagueChat: (body: string) =>
    request<{ conversation_id: number; message_id: number }>('/chat/league/share', { method: 'POST', body: JSON.stringify({ body }) }),
  // "If the season ended today"; null once a real bracket exists.
  projectedPlayoffs: (season: number) =>
    request<{ matchups: ProjectedPlayoffMatchup[] | null }>(`/seasons/${season}/playoffs/projected`),
  weekPowerRankings: (season: number, week: number) =>
    request<{ rankings: WeekPowerRanking[] }>(`/seasons/${season}/weeks/${week}/power-rankings`),
  latestPowerRankingsWeek: (season: number) => request<{ week: number | null }>(`/seasons/${season}/power-rankings/latest-week`),
  powerRankingsTrend: (season: number) => request<{ teams: PowerRankTrendTeam[] }>(`/seasons/${season}/power-rankings/trend`),
  allTimePowerRankings: () => request<{ categories: AllTimePowerCategory[] }>('/power-rankings/all-time'),
  seasonAwards: (season: number) => request<SeasonAwards>(`/seasons/${season}/awards`),
  recordBook: () => request<{ categories: RecordCategory[] }>('/records'),
  awardLeaderboards: () => request<{ categories: AwardLeaderboardCategory[] }>('/awards/all-time'),
  owners: () => request<{ owners: Owner[] }>('/owners'),
  // The Punishment Wheel: commissioners and admins edit it, a commissioner spins it once a season.
  punishmentWheel: () => request<PunishmentWheel>('/punishment-wheel'),
  addPunishment: (text: string) => request<PunishmentWheel>('/punishment-wheel/items', { method: 'POST', body: JSON.stringify({ text }) }),
  removePunishment: (id: number) => request<PunishmentWheel>(`/punishment-wheel/items/${id}`, { method: 'DELETE' }),
  spinPunishmentWheel: () => request<PunishmentWheel>('/punishment-wheel/spin', { method: 'POST' }),
  deleteCardPhoto: (ownerId: number) => request<{ status: string }>(`/owners/${ownerId}/card-photo`, { method: 'DELETE' }),
  careerProfile: (ownerId: number) => request<CareerProfile>(`/owners/${ownerId}/career`),
  ownerBadges: (ownerId: number) => request<OwnerBadges>(`/owners/${ownerId}/badges`),
  seasonProfile: (ownerId: number, season: number) => request<SeasonProfile | null>(`/owners/${ownerId}/profile?season=${season}`),
  ownerDraftGrade: (season: number, ownerId: number) =>
    request<{ grade: DraftGrade | null; narrative: string | null }>(`/seasons/${season}/owners/${ownerId}/draft-grade`),
  seasonAnalytics: (season: number) => request<SeasonAnalytics>(`/seasons/${season}/analytics`),
  careerAnalytics: () => request<CareerAnalytics>('/analytics/career'),
  seasonDraftGrades: (season: number) =>
    request<{ picks: DraftPick[]; grades: DraftGrade[]; narratives: Record<string, string | null> }>(
      `/seasons/${season}/draft-grades`,
    ),
  team: (teamId: number) => request<TeamDetail>(`/teams/${teamId}`),
  teamRoster: (teamId: number, week: number) => request<{ roster: RosterPlayer[] }>(`/teams/${teamId}/roster?week=${week}`),
  chugDeadline: () => request<ChugDeadline>('/chug/deadline'),
  chugLedger: (season?: number) =>
    request<{ season: number; owners: Record<string, ChugLedgerEvent[]> }>(season !== undefined ? `/chug/ledger?season=${season}` : '/chug/ledger'),
  chugFeed: (season?: number) =>
    request<{ chugs: ChugFeedEntry[] }>(season !== undefined ? `/chug/feed?season=${season}` : '/chug/feed'),
  toggleChugCheers: (chugId: number) =>
    request<{ cheered: boolean; cheers: { owner_id: number; name: string }[] }>(`/chug/${chugId}/cheers`, { method: 'POST' }),
  chugSeasons: () => request<{ seasons: number[] }>('/chug/seasons'),
  // No season = all-time.
  chugLeaderboard: (season?: number) =>
    request<{ season: number | null; leaderboard: ChugLeaderboardRow[] }>(
      season !== undefined ? `/chug/leaderboard?season=${season}` : '/chug/leaderboard',
    ),
  // Commissioner or site admin only.
  correctChugBalance: (ownerId: number, amount: number, note: string | null) =>
    request<{ applied: number }>(`/chug/standing/${ownerId}/correction`, { method: 'POST', body: JSON.stringify({ amount, note }) }),
  recordChugPayment: (ownerId: number, amount = 1) =>
    request<{ applied: number }>(`/chug/standing/${ownerId}/record-payment?amount=${amount}`, { method: 'POST' }),
  clearChugFine: (ownerId: number) => request<{ cleared: number }>(`/chug/standing/${ownerId}/clear-fine`, { method: 'POST' }),
  waiveChugDoubling: (ownerId: number, week: number) =>
    request<{ waived: number }>(`/chug/standing/${ownerId}/waive-doubling?week=${week}`, { method: 'POST' }),
  // Commissioner: confirm a chug's time (no seconds) or fix it with the
  // real one off the video; re-scores it and settles the record.
  reviewChugRecord: (chugId: number, seconds?: number) =>
    request<{ id: number; seconds: number; final_score: number; record_review: 'confirmed' | 'rejected' }>(`/chug/${chugId}/record-review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(seconds === undefined ? {} : { seconds }),
    }),
  chugVideoUrl: (chugId: number) => request<{ url: string; expires_in: number }>(`/chug/${chugId}/video`),
  leagueActivity: (season: number, limit?: number) =>
    request<{ items: LeagueActivityItem[] }>(`/seasons/${season}/activity${limit !== undefined ? `?limit=${limit}` : ''}`),
  nflScoreboard: () => request<{ games: NflGame[] }>('/nfl/scoreboard'),
  winProbHistory: (season: number, matchupId: number) =>
    request<WinProbHistory>(`/seasons/${season}/matchups/${matchupId}/win-prob-history`),
  // Every game this week that has a Gamecast (live, upcoming or final).
  gamecastGames: () => request<{ games: GamecastGameSummary[] }>('/nfl/live-games'),
  gamecastGame: (gameId: string) => request<LiveGame>(`/nfl/games/${encodeURIComponent(gameId)}`),
  gamecastBoxScore: (gameId: string) => request<GamecastBoxScore>(`/nfl/games/${encodeURIComponent(gameId)}/boxscore`),
  // The Lounge: the TV game's recent history (it plays on a delay), the
  // room's TV settings, and the lobby's games ranked by your stakes.
  gamecastTimeline: (gameId: string, since?: number) =>
    request<{ server_now: number; snapshots: { at: number; game: LiveGame }[] }>(
      `/nfl/games/${encodeURIComponent(gameId)}/timeline${since !== undefined ? `?since=${since}` : ''}`,
    ),
  setRoomTv: (roomId: number, body: { game_id?: string | null; delay_seconds?: number }) =>
    request<{ tv_game_id: string | null; tv_delay_seconds: number }>(`/watch-party/rooms/${roomId}/tv`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  loungeLobby: () => request<LoungeLobby>('/watch-party/lobby'),
  fantasyImpact: (gameId: string) => request<FantasyImpact>(`/nfl/games/${encodeURIComponent(gameId)}/fantasy-impact`),
  playFantasy: (gameId: string, playId: string) =>
    request<{ players: PlayFantasyPlayer[] }>(
      `/nfl/games/${encodeURIComponent(gameId)}/plays/${encodeURIComponent(playId)}/fantasy`,
    ),
  schedule: (season: number) => request<SeasonSchedule>(`/seasons/${season}/schedule`),
  standings: (season: number) =>
    request<{ standings: StandingsRow[]; playoff_team_count?: number | null; clinch?: { marks: Record<string, string[]>; byes: number; playoff_team_count: number | null } }>(
      `/seasons/${season}/standings`,
    ),
  matchupContext: (season: number, week: number) =>
    request<WeekMatchupContext>(`/seasons/${season}/weeks/${week}/matchup-context`),
  matchup: (matchupId: number) => request<WeekMatchupContextItem>(`/matchups/${matchupId}`),
  myTeam: (week?: number | null) => request<MyTeam>(week ? `/me/team?week=${week}` : '/me/team'),
  // A given season's rates (a past matchup needs its own season's rules).
  scoringRules: (season: number) =>
    request<{ season: number; rules: { stat_category: string; points_per_unit: number }[] }>(
      `/league/scoring-rules?season=${season}`,
    ),
  playerCard: (sleeperPlayerId: string) =>
    request<PlayerCard>(`/players/${encodeURIComponent(sleeperPlayerId)}/card`),
  // Both return the whole roster with new lineup_slots but without the
  // GET /me/team-only fields (points, matchup, kickoff) — see
  // applyLineupSlots in lib/queries.ts.
  moveLineup: (playerId: string, toSlot: string) =>
    request<{ roster: RosterEntry[] }>('/me/team/lineup/move', {
      method: 'POST',
      body: JSON.stringify({ sleeper_player_id: playerId, to_slot: toSlot }),
    }),
  // Sends a player back to free agency (they go on waivers for a day).
  dropPlayer: (playerId: string) =>
    request<{ roster: RosterEntry[] }>('/me/team/lineup/drop', {
      method: 'POST',
      body: JSON.stringify({ sleeper_player_id: playerId }),
    }),
  // `position` is the stored value (defenses are "DEF", shown as "D/ST").
  trendingPlayers: (kind: TrendingKind, window: TrendingWindow, source: TrendingSource, position?: string) =>
    request<TrendingPlayers>(
      `/players/trending?kind=${kind}&window=${window}&source=${source}${position ? `&position=${encodeURIComponent(position)}` : ''}`
    ),
  freeAgents: (position?: string, search?: string) => {
    // A search also finds rostered players (each tagged with its team).
    const params = [
      position && `position=${encodeURIComponent(position)}`,
      search && `search=${encodeURIComponent(search)}&include_rostered=true`,
    ]
      .filter(Boolean)
      .join('&');
    return request<{ players: FreeAgent[] }>(`/me/team/free-agents${params ? `?${params}` : ''}`);
  },
  // Two 409s are decisions, not failures: roster_full (pick someone to
  // drop and call again) and on_waivers (file a waiver claim instead).
  // Same handling as the web's addFreeAgent (frontend/src/lib/api.ts).
  addFreeAgent: async (playerId: string, dropPlayerId?: string): Promise<AddFreeAgentResult> => {
    try {
      const result = await request<{ roster: RosterEntry[]; dropped_player: RosterEntry | null }>(
        '/me/team/free-agents/add',
        { method: 'POST', body: JSON.stringify({ sleeper_player_id: playerId, drop_sleeper_player_id: dropPlayerId ?? null }) },
      );
      return { status: 'ok', ...result };
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.body?.error === 'roster_full') {
        return { status: 'roster_full', detail: e.message };
      }
      if (e instanceof ApiError && e.status === 409 && e.body?.error === 'on_waivers') {
        return { status: 'on_waivers', detail: e.message, clears_at: (e.body.clears_at as string | null) ?? null };
      }
      throw e;
    }
  },
  waiverClaims: () => request<WaiverClaimsResponse>('/me/team/waivers'),
  // `bid`: a FAAB bid, for a league that bids on waivers (guillotine).
  submitWaiverClaim: (addPlayerId: string, dropPlayerId: string | null, bid?: number) =>
    request<WaiverClaim>('/me/team/waivers/claim', {
      method: 'POST',
      body: JSON.stringify({ add_sleeper_player_id: addPlayerId, drop_sleeper_player_id: dropPlayerId, bid_amount: bid ?? null }),
    }),
  // ESPN's Waiver Claims > Edit (2026-10-12): every pending claim's id,
  // top first. A 409 means the claims changed since they were loaded.
  reorderWaiverClaims: (claimIds: number[]) =>
    request<unknown>('/me/team/waivers/claims/order', { method: 'PUT', body: JSON.stringify({ claim_ids: claimIds }) }),
  cancelWaiverClaim: (claimId: number) =>
    request<unknown>(`/me/team/waivers/claim/${claimId}/cancel`, { method: 'POST' }),
  draftState: () => request<DraftState>('/draft/state'),
  draftPool: (position?: string, search?: string) => {
    // A search also finds rostered players (each tagged with its team).
    const params = [
      position && `position=${encodeURIComponent(position)}`,
      search && `search=${encodeURIComponent(search)}&include_rostered=true`,
    ]
      .filter(Boolean)
      .join('&');
    return request<{ players: DraftPoolPlayer[] }>(`/draft/pool${params ? `?${params}` : ''}`);
  },
  // Your queue: Sleeper player ids, best first.
  draftQueue: () => request<{ queue: string[] }>('/draft/queue'),
  addToDraftQueue: (playerId: string) =>
    request<{ queue: string[] }>('/draft/queue', { method: 'POST', body: JSON.stringify({ sleeper_player_id: playerId }) }),
  removeFromDraftQueue: (playerId: string) =>
    request<{ queue: string[] }>(`/draft/queue/${encodeURIComponent(playerId)}`, { method: 'DELETE' }),
  // Send the whole new order; the server reassigns ranks from it.
  reorderDraftQueue: (playerIds: string[]) =>
    request<{ queue: string[] }>('/draft/queue/reorder', {
      method: 'PUT',
      body: JSON.stringify({ sleeper_player_ids: playerIds }),
    }),
  draftPick: (playerId: string) =>
    request<unknown>('/draft/pick', { method: 'POST', body: JSON.stringify({ sleeper_player_id: playerId }) }),
  // Auction drafts: put a player up for bid (your turn to nominate), or raise.
  draftNominate: (playerId: string, bid = 1) =>
    request<unknown>('/draft/nominate', { method: 'POST', body: JSON.stringify({ sleeper_player_id: playerId, bid }) }),
  draftBid: (amount: number) => request<unknown>('/draft/bid', { method: 'POST', body: JSON.stringify({ amount }) }),
  // Commissioner only.
  draftControl: (action: 'start' | 'pause' | 'resume' | 'undo-last-pick') =>
    request<unknown>(`/draft/${action}`, { method: 'POST' }),
  tradeTeams: () => request<{ teams: Team[] }>('/trades/teams'),
  tradeRoster: (teamId: number) => request<{ roster: TradeRosterPlayer[] }>(`/trades/teams/${teamId}/roster`),
  myTrades: () => request<{ trades: Trade[] }>('/trades/mine'),
  proposeTrade: (
    receivingTeamId: number,
    give: string[],
    receive: string[],
    note?: string,
    extra?: { drops?: string[]; counterOf?: number | null; givePicks?: number[]; receivePicks?: number[] },
  ) =>
    request<Trade>('/trades', {
      method: 'POST',
      body: JSON.stringify({
        receiving_team_id: receivingTeamId,
        give,
        receive,
        note: note || null,
        drops: extra?.drops ?? [],
        counter_of: extra?.counterOf ?? null,
        give_picks: extra?.givePicks ?? [],
        receive_picks: extra?.receivePicks ?? [],
      }),
    }),
  // Future picks you and a trade partner hold (keeper and dynasty leagues).
  tradePicks: (teamId: number) => request<{ mine: TradePick[]; theirs: TradePick[] }>(`/trades/picks?team_id=${teamId}`),
  evaluateTrade: (partnerTeamId: number, give: string[], receive: string[], drops: string[]) =>
    request<TradeEvaluation>('/trades/evaluate', {
      method: 'POST',
      body: JSON.stringify({ partner_team_id: partnerTeamId, give, receive, drops }),
    }),
  tradePartners: () => request<{ teams: TradePartner[] }>('/trades/partners'),
  tradeEvaluation: (tradeId: number) => request<TradeEvaluation>(`/trades/${tradeId}/evaluation`),
  acceptTrade: (tradeId: number, drops: string[]) =>
    request<Trade>(`/trades/${tradeId}/accept`, { method: 'POST', body: JSON.stringify({ drops }) }),
  tradeBlock: () => request<{ players: TradeBlockPlayer[] }>('/trades/block'),
  addToTradeBlock: (sleeperPlayerId: string) =>
    request<{ ok: boolean }>('/trades/block', { method: 'POST', body: JSON.stringify({ sleeper_player_id: sleeperPlayerId }) }),
  removeFromTradeBlock: (sleeperPlayerId: string) =>
    request<{ ok: boolean }>(`/trades/block/${encodeURIComponent(sleeperPlayerId)}`, { method: 'DELETE' }),
  leagueTrades: () => request<{ trades: Trade[]; settings: TradeSettings }>('/trades/league'),
  vetoVote: (tradeId: number, voting: boolean) =>
    request<Trade>(`/trades/${tradeId}/veto-vote`, { method: voting ? 'POST' : 'DELETE', body: voting ? '{}' : undefined }),
  tradeAction: (tradeId: number, action: 'accept' | 'reject' | 'cancel') =>
    request<Trade>(`/trades/${tradeId}/${action}`, { method: 'POST', body: '{}' }),
  myKeepers: () => request<MyKeepers>('/keepers/me'),
  warRoom: () => request<WarRoom>('/war-room'),
  mockBoard: () => request<MockBoard>('/war-room/mock'),
  kitty: () => request<Kitty>('/league/kitty'),
  // NFL survivor pools (2026-11-07).
  survivorPools: () => request<SurvivorHub>('/survivor/pools'),
  survivorPool: (id: number) => request<SurvivorPoolDetail>(`/survivor/pools/${id}`),
  createSurvivorPool: (body: SurvivorPoolInput) =>
    request<{ id: number; join_code: string }>('/survivor/pools', { method: 'POST', body: JSON.stringify(body) }),
  joinSurvivorPool: (body: { code?: string; pool_id?: number }) =>
    request<{ pool_id: number; entry_id: number }>('/survivor/join', { method: 'POST', body: JSON.stringify(body) }),
  survivorBoard: (entryId: number) => request<SurvivorBoard>(`/survivor/entries/${entryId}/board`),
  setSurvivorPicks: (entryId: number, teams: string[]) =>
    request<SurvivorBoard>(`/survivor/entries/${entryId}/picks`, { method: 'PUT', body: JSON.stringify({ teams }) }),
  survivorPlanner: (entryId: number) => request<SurvivorPlanner>(`/survivor/entries/${entryId}/planner`),
  survivorBuyBack: (entryId: number) => request<{ ok: boolean }>(`/survivor/entries/${entryId}/buyback`, { method: 'POST' }),
  survivorBestPick: (entryId: number) =>
    request<{ teams: string[]; week: number; pool_id: number }>(`/survivor/entries/${entryId}/best-pick`, { method: 'POST' }),
  // The notification inbox (2026-11-08).
  notifications: () => request<{ notifications: InboxNotification[]; unread: number }>('/notifications'),
  notificationsUnread: () => request<{ unread: number }>('/notifications/unread'),
  notificationChugs: () => request<{ chugs: ChugsOwed[] }>('/notifications/chugs'),
  notificationLeagues: () => request<{ leagues: LeagueNotificationLevel[] }>('/notifications/leagues'),
  setNotificationLeague: (leagueId: number, level: LeagueNotificationLevel['level']) =>
    request<{ leagues: LeagueNotificationLevel[] }>(`/notifications/leagues/${leagueId}`, { method: 'PUT', body: JSON.stringify({ level }) }),
  // The Reply button on a chat push.
  replyToChat: (conversationId: number, body: string) =>
    request<{ conversation_id: number; message_id: number }>(`/chat/conversations/${conversationId}/reply`, { method: 'POST', body: JSON.stringify({ body }) }),
  markNotificationsRead: (ids?: number[]) =>
    request<{ unread: number }>('/notifications/read', { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) }),
  addKittyEntry: (entry: { owner_id: number | null; amount: number; reason: string }) =>
    request<Kitty>('/league/kitty', { method: 'POST', body: JSON.stringify(entry) }),
  setKittyPaid: (id: number, paid: boolean) => request<Kitty>(`/league/kitty/${id}/paid`, { method: 'POST', body: JSON.stringify({ paid }) }),
  deleteKittyEntry: (id: number) => request<Kitty>(`/league/kitty/${id}`, { method: 'DELETE' }),
  offseason: () => request<OffseasonState>('/league/offseason'),
  setOffseason: (body: { lock?: boolean; cleared?: boolean }) =>
    request<OffseasonState>('/league/offseason', { method: 'PUT', body: JSON.stringify(body) }),
  nudgeKeepers: () => request<{ nudged: number }>('/war-room/keeper-nudge', { method: 'POST' }),
  saveKeepers: (espnPlayerIds: number[]) =>
    request<unknown>('/keepers/me', { method: 'PUT', body: JSON.stringify({ espn_player_ids: espnPlayerIds }) }),
  // Commissioner only.
  setKeeperRules: (rules: {
    season: number;
    max_keepers: number;
    max_consecutive_years: number | null;
    keeper_deadline: string | null;
    cost_mode?: KeeperCostMode;
    cost_step?: number;
    tag_fees?: number[];
  }) =>
    request<KeeperRules>('/keepers/rules', { method: 'PUT', body: JSON.stringify(rules) }),
  setKeepersLocked: (season: number, locked: boolean) =>
    request<KeeperRules>(`/keepers/rules/${locked ? 'lock' : 'unlock'}`, { method: 'POST', body: JSON.stringify({ season }) }),
  chatConversations: () => request<{ conversations: ChatConversation[] }>('/chat/conversations'),
  // Chronological, 50 per page; `before` pages back from a message id.
  chatMessages: (conversationId: number, before?: number) =>
    request<{ messages: ChatMessage[] }>(
      `/chat/conversations/${conversationId}/messages${before ? `?before=${before}` : ''}`,
    ),
  // The number on the app icon (lib/appBadge.ts).
  chatBadge: () => request<{ chat: number; commish: number; total: number }>('/chat/badge'),
  markChatRead: (conversationId: number) =>
    request<{ last_read_message_id: number | null }>(`/chat/conversations/${conversationId}/read`, { method: 'POST' }),
  // Toggles; the server broadcasts the result to everyone over the socket.
  reactToMessage: (messageId: number, emoji: string) =>
    request<{ added: boolean }>(`/chat/messages/${messageId}/react`, { method: 'POST', body: JSON.stringify({ emoji }) }),
  // Your own messages only; it disappears for everyone over the socket.
  deleteMessage: (messageId: number) => request<{ status: string }>(`/chat/messages/${messageId}`, { method: 'DELETE' }),
  // Report and block (App Review's rule for user-generated content).
  reportMessage: (messageId: number, reason: ReportReason, details?: string) =>
    request<{ status: string }>(`/chat/messages/${messageId}/report`, { method: 'POST', body: JSON.stringify({ reason, details }) }),
  blockedOwners: () => request<{ blocked: { owner_id: number; display_name: string }[] }>('/chat/blocks'),
  blockOwner: (ownerId: number) => request<{ status: string }>(`/chat/blocks/${ownerId}`, { method: 'POST' }),
  unblockOwner: (ownerId: number) => request<{ status: string }>(`/chat/blocks/${ownerId}`, { method: 'DELETE' }),
  // Commish Corner read tracking (2026-10): who has seen a post, who
  // hasn't, who opened its link — commissioner / poster only.
  announcementReceipts: (messageId: number) => request<AnnouncementReceipts>(`/chat/messages/${messageId}/receipts`),
  recordLinkOpen: (messageId: number, url: string) =>
    request<{ status: string }>(`/chat/messages/${messageId}/link-open`, { method: 'POST', body: JSON.stringify({ url }) }),
  // Short-lived ticket for the chat WebSocket handshake, which can't
  // carry the Authorization header (backend/app/routers/auth.py's issue_ticket).
  chatSocketTicket: () => request<{ ticket: string }>('/auth/ticket?purpose=ws', { method: 'POST' }),
  chatMembers: async () => (await request<{ members: ChatMember[] }>('/chat/members')).members,
  // Opens (or creates) your one-on-one conversation with a league member.
  startDirectConversation: async (ownerId: number) =>
    (
      await request<{ conversation_id: number }>('/chat/conversations/direct', {
        method: 'POST',
        body: JSON.stringify({ owner_id: ownerId }),
      })
    ).conversation_id,
  // Two or more people: a group chat (one person opens your DM instead).
  startGroupConversation: async (ownerIds: number[], name?: string) =>
    (
      await request<{ conversation_id: number }>('/chat/conversations/group', {
        method: 'POST',
        body: JSON.stringify({ owner_ids: ownerIds, name: name || null }),
      })
    ).conversation_id,
  chatConversationMembers: async (conversationId: number) =>
    (await request<{ members: ChatConversationMember[] }>(`/chat/conversations/${conversationId}/members`)).members,
  addChatParticipants: (conversationId: number, ownerIds: number[]) =>
    request<{ members: ChatConversationMember[] }>(`/chat/conversations/${conversationId}/participants`, {
      method: 'POST',
      body: JSON.stringify({ owner_ids: ownerIds }),
    }),
  renameGroupChat: (conversationId: number, name: string) =>
    request<{ ok: boolean }>(`/chat/conversations/${conversationId}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  // Off your own list, history included; a new message brings it back.
  deleteConversation: (conversationId: number) =>
    request<{ ok: boolean }>(`/chat/conversations/${conversationId}`, { method: 'DELETE' }),
  // Bet tracking — tracking only. Private unless shared to league chat.
  bets: () => request<{ enabled: boolean; bets: Bet[] }>('/bets'),
  betsInGame: (eventId: string) => request<{ enabled: boolean; bets: Bet[] }>(`/bets/games/${encodeURIComponent(eventId)}`),
  sharedBet: (betId: number) => request<Bet>(`/bets/shared/${betId}`),
  // League Bets (backend app/routers/league_bets.py).
  leagueBets: () => request<LeagueFeed>('/bets/league'),
  leagueBetsBoard: (range: 'season' | 'week', parlays: boolean) =>
    request<LeagueBoard>(`/bets/league/board?range=${range}&parlays=${parlays}`),
  leagueBetGames: () => request<{ games: LeagueGameSummary[] }>('/bets/league/games'),
  leagueBetGame: (eventId: string) => request<LeagueGame>(`/bets/league/games/${encodeURIComponent(eventId)}`),
  leagueBetMember: (userId: number) => request<LeagueMemberCard>(`/bets/league/members/${userId}`),
  tailBet: (betId: number) => request<{ tailed: boolean; bet_id: number }>(`/bets/league/bets/${betId}/tail`, { method: 'POST' }),
  reactToBet: (betId: number, kind: BetReaction, on: boolean) =>
    request<ReactionCounts>(`/bets/league/bets/${betId}/reactions/${kind}`, { method: on ? 'PUT' : 'DELETE' }),
  followBettor: (userId: number, on: boolean) =>
    request<{ following: boolean }>(`/bets/league/members/${userId}/follow`, { method: on ? 'PUT' : 'DELETE' }),
  parseBetSlip: (imageBase64: string, mediaType: string) =>
    request<ParsedSlip>('/bets/parse-slip', { method: 'POST', body: JSON.stringify({ image_base64: imageBase64, media_type: mediaType }) }),
  // A shared-bet link's page text, read on the phone (components/bets/BetLinkReader.tsx).
  parseBetPage: (url: string, text: string) =>
    request<ParsedSlip>('/bets/parse-page', { method: 'POST', body: JSON.stringify({ url, text }) }),
  createBet: (bet: DraftBet & { source: 'screenshot' | 'manual'; share?: boolean }) => request<Bet>('/bets', { method: 'POST', body: JSON.stringify(bet) }),
  setBetStatus: (betId: number, status: BetStatus | 'auto') =>
    request<Bet>(`/bets/${betId}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  setBetLegStatus: (betId: number, legId: number, status: BetLegStatus) =>
    request<Bet>(`/bets/${betId}/legs/${legId}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  deleteBet: (betId: number) => request<{ deleted: boolean }>(`/bets/${betId}`, { method: 'DELETE' }),
  shareBet: (betId: number) => request<{ shared: boolean; posted: boolean }>(`/bets/${betId}/share`, { method: 'POST' }),
  unshareBet: (betId: number) => request<{ shared: boolean }>(`/bets/${betId}/share`, { method: 'DELETE' }),
  // A 503 means GIF search isn't configured on the server (no GIPHY key).
  searchGifs: async (query: string) => (await request<{ gifs: ChatGif[] }>(`/chat/gifs?search=${encodeURIComponent(query)}`)).gifs,
  // A single-use, 60-second sign-in link for the in-app browser
  // (backend/app/routers/auth.py's native_web_handoff) — see lib/webHandoff.ts.
  webHandoff: () => request<{ ticket: string }>('/auth/native/web-handoff', { method: 'POST' }),
  watchPartyRooms: () => request<WatchPartyRoomsResponse>('/watch-party/rooms'),
  // "Start a watch party": an open room the whole league can join, with
  // its own TV (optionally starting on a game).
  createWatchParty: (gameId?: string | null) =>
    request<{ id: number }>('/watch-party/rooms', { method: 'POST', body: JSON.stringify({ kind: 'party', game_id: gameId ?? null }) }),
  // Ends an open watch party (its host or the commissioner).
  endWatchParty: (roomId: number) => request<unknown>(`/watch-party/rooms/${roomId}`, { method: 'DELETE' }),
  createWatchPartyRoom: (name: string, invitedOwnerIds: number[]) =>
    request<{ id: number }>('/watch-party/rooms', { method: 'POST', body: JSON.stringify({ name, invited_owner_ids: invitedOwnerIds }) }),
  watchPartyMembers: (roomId: number) =>
    request<{ members: WatchPartyRoomMember[]; created_by_owner_id: number }>(`/watch-party/rooms/${roomId}/members`),
  removeWatchPartyMember: (roomId: number, ownerId: number) =>
    request<unknown>(`/watch-party/rooms/${roomId}/members/${ownerId}`, { method: 'DELETE' }),
  // Long-lived (one sitting) ticket for the fantasy-digest socket.
  // A LiveKit token for a Watch Party's video call (League Lounge included).
  // The draft room's cameras (backend POST /draft/video-token, 2026-10-28).
  draftVideoToken: () => request<{ token: string; url: string; room_name: string }>('/draft/video-token', { method: 'POST' }),
  watchPartyToken: (roomId: number) =>
    request<{ token: string; url: string; room_name: string }>(`/watch-party/rooms/${roomId}/token`, { method: 'POST', body: '{}' }),
  watchPartySocketTicket: () => request<{ ticket: string }>('/auth/ticket?purpose=watch_party_ws', { method: 'POST' }),
  loungeRooms: async () => (await request<{ rooms: LoungeRoom[] }>('/lounge/rooms')).rooms,
  createLoungeRoom: (name: string, password: string) =>
    request<{ id: number; slug: string; name: string }>('/lounge/rooms', { method: 'POST', body: JSON.stringify({ name, password }) }),
  closeLoungeRoom: (roomId: number) => request<unknown>(`/lounge/rooms/${roomId}`, { method: 'DELETE' }),
  // A LiveKit token for the native Lounge room. The room's creator gets
  // in without the password; everyone else needs it.
  joinLounge: (slug: string, password?: string, displayName?: string) =>
    request<{ token: string; url: string; room_name: string; display_name: string }>(`/lounge/rooms/${encodeURIComponent(slug)}/join`, {
      method: 'POST',
      body: JSON.stringify({ password: password || '', display_name: displayName || '' }),
    }),
  // Friends you invite to a Lounge get in without the password.
  inviteToLounge: (roomId: number, userIds: number[]) =>
    request<{ invited: number; new: number }>(`/lounge/rooms/${roomId}/invites`, { method: 'POST', body: JSON.stringify({ user_ids: userIds }) }),
  uninviteFromLounge: (roomId: number, userId: number) =>
    request<unknown>(`/lounge/rooms/${roomId}/invites/${userId}`, { method: 'DELETE' }),
  loungeInvites: async () => (await request<{ invites: LoungeInvite[] }>('/lounge/invites')).invites,
  // ---- Friends (accounts, not league owners: they work across leagues) ----
  friends: () => request<FriendsList>('/friends'),
  myUsername: async () => (await request<{ username: string | null }>('/friends/me')).username,
  setUsername: (username: string) =>
    request<{ username: string }>('/friends/me/username', { method: 'PUT', body: JSON.stringify({ username }) }),
  searchFriends: async (q: string) =>
    (await request<{ results: FriendPerson[] }>(`/friends/search?q=${encodeURIComponent(q)}`)).results,
  playedWith: async () => (await request<{ people: FriendPerson[] }>('/friends/played-with')).people,
  sendFriendRequest: (userId: number) =>
    request<{ relationship: FriendRelationship }>('/friends/requests', { method: 'POST', body: JSON.stringify({ user_id: userId }) }),
  acceptFriend: (userId: number) => request<{ relationship: FriendRelationship }>(`/friends/requests/${userId}/accept`, { method: 'POST' }),
  removeFriend: (userId: number) => request<unknown>(`/friends/${userId}`, { method: 'DELETE' }),
  // ---- The Weekend TV (backend app/routers/tv.py): connect a TV by its code ----
  approveTv: (code: string) =>
    request<{ device_name: string }>('/tv/pair/approve', { method: 'POST', body: JSON.stringify({ code }) }),
  listTvs: async () => (await request<{ devices: PairedTv[] }>('/tv/devices')).devices,
  disconnectTv: (id: number) => request<{ ok: boolean }>(`/tv/devices/${id}`, { method: 'DELETE' }),
  // Phone to TV: open a screen on your TVs, or press one remote button. `delivered` = TVs that got it.
  sendToTv: (cmd: TvCommand) => request<{ delivered: number }>('/tv/send', { method: 'POST', body: JSON.stringify(cmd) }),
  // ---- Commissioner tools (backend enforces commissioner-only) ----
  leaguesMine: () => request<{ leagues: LeagueInfo[]; active_league_id: number | null }>('/leagues/mine'),
  // Commissioner-only (2026-10). Type, roster and draft style change only
  // until the draft is set up; head-to-head vs total points any time.
  updateLeagueFormat: (leagueId: number, format: Partial<LeagueFormat>) =>
    request<LeagueInfo>(`/leagues/${leagueId}/format`, { method: 'PATCH', body: JSON.stringify(format) }),
  // The chug rule as a per-league house rule (2026-10), commissioner-only.
  updateHouseRules: (leagueId: number, rules: { chug_enabled?: boolean; chug_rule_name?: string }) =>
    request<LeagueInfo>(`/leagues/${leagueId}/house-rules`, { method: 'PATCH', body: JSON.stringify(rules) }),
  renameLeague: (leagueId: number, name: string) =>
    request<LeagueInfo>(`/leagues/${leagueId}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  playoffSettings: () => request<PlayoffSettings>('/league/playoff-settings'),
  updatePlayoffSettings: (season: number, playoffTeamCount: number, weeksPerMatchup: number, startWeek: number | null) =>
    request<PlayoffSettings>('/league/playoff-settings', {
      method: 'PUT',
      body: JSON.stringify({ season, playoff_team_count: playoffTeamCount, weeks_per_matchup: weeksPerMatchup, start_week: startWeek }),
    }),
  leagueMembers: async (leagueId: number) =>
    (await request<{ members: LeagueMember[] }>(`/leagues/${leagueId}/members`)).members,
  setMemberRole: (leagueId: number, userId: number, role: 'commissioner' | 'member') =>
    request<unknown>(`/leagues/${leagueId}/members/${userId}`, { method: 'PATCH', body: JSON.stringify({ role }) }),
  removeMember: (leagueId: number, userId: number) =>
    request<unknown>(`/leagues/${leagueId}/members/${userId}`, { method: 'DELETE' }),
  leagueTeams: async (leagueId: number) => (await request<{ teams: LeagueTeam[] }>(`/leagues/${leagueId}/teams`)).teams,
  reassignTeam: (leagueId: number, teamId: number, userId: number) =>
    request<LeagueTeam>(`/leagues/${leagueId}/teams/${teamId}/reassign`, { method: 'POST', body: JSON.stringify({ user_id: userId }) }),
  createTeamForMember: (leagueId: number, userId: number, teamName: string) =>
    request<LeagueTeam>(`/leagues/${leagueId}/teams/for-member`, {
      method: 'POST',
      body: JSON.stringify({ user_id: userId, team_name: teamName }),
    }),
  scoringRulesEditor: () => request<{ season: number; rules: ScoringRule[] }>('/league/scoring-rules'),
  // The scoring editor (2026-10): every stat a league can score, its
  // value here, a live preview, and requests for stats not tracked yet.
  scoringCatalog: () => request<ScoringCatalog>('/league/scoring-catalog'),
  scoringPreview: (rules: Record<string, number>) =>
    request<{ week: number | null; players: PreviewPlayer[] }>('/league/scoring-preview', { method: 'POST', body: JSON.stringify({ rules }) }),
  requestScoringStat: (message: string) =>
    request<{ status: string }>('/league/scoring-requests', { method: 'POST', body: JSON.stringify({ message }) }),
  updateScoringRules: (season: number, rules: Record<string, number>) =>
    request<{ season: number; rules: ScoringRule[] }>('/league/scoring-rules', { method: 'PUT', body: JSON.stringify({ season, rules }) }),
  keeperRules: () => request<KeeperRules>('/keepers/rules'),
  rosterSlots: () => request<{ roster_slots: Record<string, number> | null; editable: boolean }>('/draft/roster-slots'),
  setRosterSlots: (rosterSlots: Record<string, number>) =>
    request<{ roster_slots: Record<string, number>; editable: boolean }>('/draft/roster-slots', {
      method: 'PUT',
      body: JSON.stringify({ roster_slots: rosterSlots }),
    }),
  positionMax: () => request<{ position_max: Record<string, number> | null; editable: boolean }>('/draft/position-max'),
  setPositionMax: (positionMax: Record<string, number>) =>
    request<unknown>('/draft/position-max', { method: 'PUT', body: JSON.stringify({ position_max: positionMax }) }),
  teamCurrentRoster: async (leagueId: number, teamId: number) =>
    (await request<{ roster: RosterEntry[] }>(`/leagues/${leagueId}/teams/${teamId}/roster`)).roster,
  commissionerSwap: (leagueId: number, teamId: number, a: string, b: string) =>
    request<{ roster: RosterEntry[] }>(`/leagues/${leagueId}/teams/${teamId}/roster/swap`, {
      method: 'POST',
      body: JSON.stringify({ sleeper_player_id_a: a, sleeper_player_id_b: b }),
    }),
  commissionerDrop: (leagueId: number, teamId: number, playerId: string) =>
    request<{ roster: RosterEntry[] }>(`/leagues/${leagueId}/teams/${teamId}/roster/drop`, {
      method: 'POST',
      body: JSON.stringify({ sleeper_player_id: playerId }),
    }),
  commissionerMove: (leagueId: number, teamId: number, playerId: string, toSlot: string) =>
    request<{ roster: RosterEntry[] }>(`/leagues/${leagueId}/teams/${teamId}/roster/move`, {
      method: 'POST',
      body: JSON.stringify({ sleeper_player_id: playerId, to_slot: toSlot }),
    }),
  // Same two 409s as addFreeAgent; on_waivers can be overridden.
  commissionerAdd: async (leagueId: number, teamId: number, playerId: string, overrideWaivers?: boolean): Promise<CommissionerAddResult> => {
    try {
      const { roster } = await request<{ roster: RosterEntry[] }>(`/leagues/${leagueId}/teams/${teamId}/roster/add`, {
        method: 'POST',
        body: JSON.stringify({ sleeper_player_id: playerId, override_waivers: overrideWaivers }),
      });
      return { status: 'ok', roster };
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.body?.error === 'on_waivers') {
        return { status: 'on_waivers', detail: e.message, clears_at: (e.body.clears_at as string | null) ?? null };
      }
      if (e instanceof ApiError && e.status === 409) return { status: 'roster_full' };
      throw e;
    }
  },
  tradeSettings: () => request<TradeSettings>('/trades/settings'),
  updateTradeSettings: (
    season: number,
    tradeDeadline: string | null,
    review: { mode: TradeReviewMode; hours: number; vetoVotesNeeded: number | null },
  ) =>
    request<TradeSettings>('/trades/settings', {
      method: 'PUT',
      body: JSON.stringify({
        season,
        trade_deadline: tradeDeadline,
        review_required: review.mode === 'approval',
        review_mode: review.mode,
        review_hours: review.hours,
        veto_votes_needed: review.vetoVotesNeeded,
      }),
    }),
  pendingTrades: async () => (await request<{ trades: Trade[] }>('/trades/pending')).trades,
  reviewTrade: (tradeId: number, approve: boolean, reason?: string) =>
    request<Trade>(`/trades/${tradeId}/review`, { method: 'POST', body: JSON.stringify({ approve, reason: reason || null }) }),
  // ---- Commissioner Tools overhaul (2026-10-23) ----
  commishSummary: () => request<CommishSummary>('/league/commish/summary'),
  commishMembers: () => request<{ league_id: number; invite_code: string; me: number; members: CommishMember[] }>('/league/commish/members'),
  commishCalendar: () => request<CommishCalendar>('/league/commish/calendar'),
  commishTrades: () => request<CommishTradeReview>('/league/commish/trades'),
  commishWaivers: () => request<CommishWaivers>('/league/commish/waivers'),
  saveWaiverRules: (rules: WaiverRules) =>
    request<{ settings: WaiverRules }>('/league/commish/waivers', { method: 'PUT', body: JSON.stringify(rules) }),
  runWaiversNow: () => request<{ players: number; claims_won: number }>('/league/commish/waivers/run', { method: 'POST', body: '{}' }),
  sendLineupNote: (teamId: number, note: string) =>
    request<{ sent: boolean }>('/league/commish/lineup-note', { method: 'POST', body: JSON.stringify({ team_id: teamId, note }) }),
  commishAnnouncements: () => request<CommishAnnouncements>('/league/commish/announcements'),
  postAnnouncement: (title: string, body: string, notify: boolean, sendAt: string | null) =>
    request<{ scheduled_id: number | null; message_id: number | null }>('/league/commish/announcements', {
      method: 'POST',
      body: JSON.stringify({ title, body, notify, send_at: sendAt }),
    }),
  cancelAnnouncement: (id: number) => request<unknown>(`/league/commish/announcements/${id}`, { method: 'DELETE' }),
  commishLog: () => request<{ public: boolean; changes: CommishChange[] }>('/league/commish/log'),
  setCommishLogPublic: (isPublic: boolean) =>
    request<{ public: boolean }>('/league/commish/log/visibility', { method: 'PUT', body: JSON.stringify({ public: isPublic }) }),
  leagueChanges: () => request<{ public: boolean; changes: CommishChange[] }>('/league/changes'),
  createPoll: (leagueId: number, question: string, options: string[]) =>
    request<Poll>(`/leagues/${leagueId}/polls`, { method: 'POST', body: JSON.stringify({ question, options }) }),
  closePoll: (leagueId: number, pollId: number) => request<Poll>(`/leagues/${leagueId}/polls/${pollId}`, { method: 'PATCH' }),
  rivalrySuggestions: (leagueId: number) =>
    request<{ suggestions: RivalrySuggestion[] }>(`/leagues/${leagueId}/rivalry-suggestions`),
  approveRivalry: (leagueId: number, id: number, name: string, tagline: string) =>
    request<{ rivalry: unknown }>(`/leagues/${leagueId}/rivalry-suggestions/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ name, tagline: tagline || null }),
    }),
  dismissRivalry: (leagueId: number, id: number) =>
    request<{ ok: boolean }>(`/leagues/${leagueId}/rivalry-suggestions/${id}/dismiss`, { method: 'POST' }),
  espnConnection: () => request<EspnConnectionStatus>('/league/espn-connection'),
  // The league's own chat-filter words (backend app/moderation.py), commissioner only.
  chatFilter: () => request<{ words: string[] }>('/league/chat-filter'),
  updateChatFilter: (words: string[]) =>
    request<{ words: string[] }>('/league/chat-filter', { method: 'PUT', body: JSON.stringify({ words }) }),
  // The league's ESPN link (or its number); the two cookies only for a
  // private league (2026-10-24).
  connectEspn: (leagueUrl: string, espnS2?: string, espnSwid?: string) =>
    request<unknown>('/league/espn-connection', {
      method: 'POST',
      body: JSON.stringify({ league_url: leagueUrl, espn_s2: espnS2 || null, espn_swid: espnSwid || null }),
    }),
  disconnectEspn: () => request<unknown>('/league/espn-connection', { method: 'DELETE' }),
  // Mirror mode and moving the league over for good (2026-10-24).
  leagueSwitch: () => request<LeagueSwitchStatus>('/league/switch'),
  requestLeagueSwitch: () =>
    request<{ switched: boolean; effective_week: number; status: LeagueSwitchStatus }>('/league/switch', { method: 'POST', body: '{}' }),
  cancelLeagueSwitch: () => request<unknown>('/league/switch', { method: 'DELETE' }),
  // A league brought in from Sleeper (2026-10-24): just its link or id.
  sleeperConnection: () => request<SleeperConnectionStatus>('/league/sleeper-connection'),
  connectSleeper: (league: string) =>
    request<unknown>('/league/sleeper-connection', { method: 'POST', body: JSON.stringify({ league }) }),
  disconnectSleeper: () => request<unknown>('/league/sleeper-connection', { method: 'DELETE' }),
  syncSleeper: () => request<unknown>('/league/sleeper-connection/sync', { method: 'POST', body: '{}' }),
  syncEspn: () => request<unknown>('/league/espn-connection/sync', { method: 'POST', body: '{}' }),
  // ---- Admin dashboard (site owner only; the backend checks every call) ----
  admin: {
    badges: () => request<A.AdminBadges>('/admin/badges'),
    overview: (days = 7) => request<A.AdminOverview>(`/admin/overview?days=${days}`),
    timeseries: (days = 30) => request<A.AdminTimeseries>(`/admin/timeseries?days=${days}`),
    features: (days = 30) => request<A.FeatureUsage>(`/admin/features?days=${days}`),
    activity: (limit = 15) => request<A.AdminActivity>(`/admin/activity?limit=${limit}`),
    alerts: () => request<A.AdminAlerts>('/admin/alerts'),
    systemHealth: () => request<A.AdminSystemHealth>('/admin/system-health'),
    online: () => request<{ owners: A.OnlineOwner[] }>('/admin/online'),
    live: () => request<A.AdminLive>('/admin/live'),
    engagement: (days = 30) => request<A.AdminEngagement>(`/admin/engagement?days=${days}`),
    aiUsage: (days = 7) => request<A.AdminAiUsage>(`/admin/ai-usage?days=${days}`),
    navigation: (days = 30) => request<A.NavigationHeatmap>(`/admin/navigation?days=${days}`),
    paths: (days = 30) => request<A.AdminPaths>(`/admin/paths?days=${days}`),
    users: (search: string, status: A.AdminUserStatus) =>
      request<A.AdminUserList>(`/admin/users?status=${status}${search ? `&search=${encodeURIComponent(search)}` : ''}`),
    user: (userId: number) => request<A.AdminUserDetail>(`/admin/users/${userId}`),
    setUserIsAdmin: (userId: number, isAdmin: boolean) =>
      request<A.AdminUserDetail>(`/admin/users/${userId}/admin`, { method: 'PATCH', body: JSON.stringify({ is_admin: isAdmin }) }),
    // A refusal lists its reasons in detail.blockers.
    deleteUser: async (userId: number) => {
      try {
        await request<unknown>(`/admin/users/${userId}`, { method: 'DELETE' });
      } catch (e) {
        const blockers = e instanceof ApiError ? ((e.body?.detail as { blockers?: string[] } | undefined)?.blockers ?? null) : null;
        if (blockers?.length) throw new Error(blockers.join('; '));
        throw e;
      }
    },
    leagues: (days = 7) => request<A.AdminLeagueList>(`/admin/leagues?days=${days}`),
    league: (leagueId: number, days = 7) => request<A.AdminLeagueDetail>(`/admin/leagues/${leagueId}?days=${days}`),
    crashes: (days = 30) => request<A.CrashReports>(`/admin/crashes?days=${days}`),
    errors: (days = 7) => request<A.AdminErrors>(`/admin/errors?days=${days}`),
    error: (fingerprint: string) => request<A.AdminErrorDetail>(`/admin/errors/${encodeURIComponent(fingerprint)}`),
    security: (days = 7) => request<A.AdminSecurity>(`/admin/security?days=${days}`),
    audit: (limit = 50, offset = 0) => request<A.AdminAuditLog>(`/admin/audit?limit=${limit}&offset=${offset}`),
    recaps: () => request<A.AdminRecaps>('/admin/recaps'),
    waitlist: () => request<A.AdminWaitlist>('/admin/waitlist'),
    taps: (days = 30) => request<A.AdminTaps>(`/admin/taps?days=${days}`),
    inbox: () => request<A.AdminInbox>('/admin/inbox'),
    claim: (kind: A.AdminInboxKind, ref: string, mine: boolean) =>
      request<{ ok: true }>(mine ? '/admin/inbox/claim' : '/admin/inbox/unclaim', { method: 'POST', body: JSON.stringify({ kind, ref }) }),
    setDone: (kind: A.AdminInboxKind, ref: string, done: boolean) =>
      request<{ ok: true }>('/admin/inbox/done', { method: 'POST', body: JSON.stringify({ kind, ref, done }) }),
    // One of the jobs in components/admin/AdminJobs.tsx's JOBS.
    // A full ESPN sync can take minutes, longer than the usual timeout.
    runJob: (path: string) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5 * 60_000);
      return request<Record<string, unknown>>(path, { method: 'POST', signal: controller.signal }).finally(() => clearTimeout(timer));
    },
  },
  playerView: (view: Exclude<PlayerViewKey, 'matchup'>, playerIds: string[]) =>
    request<PlayerViewData>(`/me/team/player-views/${view}?ids=${encodeURIComponent(playerIds.join(','))}`),
  // ---- Onboarding: email accounts and leagues (frontend/src/lib/authApi.ts, leaguesApi.ts) ----
  signup: (email: string, password: string, displayName: string) =>
    request<{ token: string }>('/auth/signup', { method: 'POST', body: JSON.stringify({ email, password, display_name: displayName }) }),
  login: (email: string, password: string) =>
    request<{ token: string }>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  forgotPassword: (email: string) =>
    request<{ message: string }>('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }),
  createLeague: (
    name: string,
    options?: {
      teamCount?: number;
      scoring?: ScoringPreset;
      keepers?: boolean;
      makeActive?: boolean;
      format?: Omit<LeagueFormat, 'type_settings'> & { type_settings?: Record<string, number> };
    },
  ) =>
    request<LeagueInfo>('/leagues', {
      method: 'POST',
      body: JSON.stringify({
        name,
        team_count: options?.teamCount,
        scoring: options?.scoring,
        keepers: options?.keepers,
        make_active: options?.makeActive ?? false,
        ...(options?.format ?? {}),
      }),
    }),
  // Which sign-in buttons to show (Google once it's set up server-side).
  signInProviders: () => request<{ google: boolean }>('/auth/providers'),
  // The "Custom" option on Create a League: goes to the site admin.
  requestCustomLeague: (message: string) =>
    request<{ status: string }>('/leagues/custom-request', { method: 'POST', body: JSON.stringify({ message }) }),
  // Every league format option and whether a new league can pick it yet.
  leagueFormats: () => request<FormatOptions>('/leagues/formats'),
  // `inviteCode` may be a bare code or a pasted join link.
  joinLeague: (inviteCode: string, makeActive = false) =>
    request<LeagueInfo>('/leagues/join', { method: 'POST', body: JSON.stringify({ invite_code: inviteCode, make_active: makeActive }) }),
  previewLeague: (codeOrLink: string) => request<LeaguePreview>(`/leagues/preview?code=${encodeURIComponent(codeOrLink)}`),
  setDraftSchedule: (iso: string) => request<unknown>('/draft/schedule', { method: 'PUT', body: JSON.stringify({ scheduled_start: iso }) }),
  createTeam: (leagueId: number, teamName: string) =>
    request<LeagueTeam>(`/leagues/${leagueId}/teams`, { method: 'POST', body: JSON.stringify({ team_name: teamName }) }),
  selectLeague: (leagueId: number) =>
    request<{ active_league_id: number }>(`/leagues/${leagueId}/select`, { method: 'POST', body: '{}' }),
  // Who's left to claim, plus your own team if your account already has
  // one here and who else is already on The Weekend (2026-10-28).
  leagueClaims: (leagueId: number) =>
    request<{
      platform?: string | null;
      owners: { owner_id: number; display_name: string; team_name?: string | null }[];
      yours?: { owner_id: number; team_name: string } | null;
      already_here?: { display_name: string; team_name: string; member: boolean }[];
      shared_login?: { team_id: number; team_name: string }[];
    }>(`/leagues/${leagueId}/unclaimed-owners`),
  chooseMyTeam: (leagueId: number, teamId: number) =>
    request<{ kept_team_id: number; freed: string[] }>(`/leagues/${leagueId}/my-team`, {
      method: 'POST',
      body: JSON.stringify({ team_id: teamId }),
    }),
  notMyTeam: (leagueId: number, note?: string) =>
    request<{ reported: boolean }>(`/leagues/${leagueId}/not-my-team`, { method: 'POST', body: JSON.stringify({ note: note ?? null }) }),
  unclaimedOwners: async (leagueId: number) =>
    (await request<{ owners: { owner_id: number; display_name: string; team_name?: string | null }[] }>(`/leagues/${leagueId}/unclaimed-owners`))
      .owners,
  // "Found your league" (2026-10-24): an ESPN or Sleeper league looked up
  // before bringing it in. Saves nothing.
  // A Sleeper user's leagues this season, by username (2026-10-24).
  sleeperLeagues: (username: string) =>
    request<{ leagues: { league_id: string; name: string; teams: number | null; status: string | null }[]; season: number }>(
      `/leagues/sleeper-leagues?username=${encodeURIComponent(username)}`,
    ),
  // "Ask to join" a league that's already on The Weekend: pushes its commissioner.
  requestJoin: (platform: 'espn' | 'sleeper', externalId: string) =>
    request<{ sent: boolean; league: string; commissioner: string }>('/leagues/request-join', {
      method: 'POST',
      body: JSON.stringify({ platform, external_id: externalId }),
    }),
  importPreview: (platform: 'espn' | 'sleeper', league: string, espnS2?: string, espnSwid?: string) =>
    request<ImportPreview>('/leagues/import-preview', {
      method: 'POST',
      body: JSON.stringify({ platform, league, espn_s2: espnS2 || null, espn_swid: espnSwid || null }),
    }),
  // Both return a fresh session token (owner_id lives in it) — sign in with it.
  claimOwner: (leagueId: number, ownerId: number) =>
    request<{ owner_id: number; claimed: boolean; token: string }>(`/leagues/${leagueId}/claim-owner`, {
      method: 'POST',
      body: JSON.stringify({ owner_id: ownerId }),
    }),
  createCoOwnerInvite: async () =>
    (await request<{ invite_code: string }>('/leagues/co-owner-invite', { method: 'POST', body: '{}' })).invite_code,
  redeemCoOwnerInvite: (inviteCode: string) =>
    request<{ owner_id: number; token: string }>('/leagues/co-owner-invites/redeem', {
      method: 'POST',
      body: JSON.stringify({ invite_code: inviteCode }),
    }),
  swapLineup: (playerIdA: string, playerIdB: string) =>
    request<{ roster: RosterEntry[] }>('/me/team/lineup/swap', {
      method: 'POST',
      body: JSON.stringify({ sleeper_player_id_a: playerIdA, sleeper_player_id_b: playerIdB }),
    }),
};

export function chatSocketUrl(ticket: string): string {
  return `${API_BASE_URL.replace(/^http/, 'ws')}/chat/ws?ticket=${encodeURIComponent(ticket)}`;
}

export function draftSocketUrl(ticket: string, season: number): string {
  return `${API_BASE_URL.replace(/^http/, 'ws')}/draft/ws?ticket=${encodeURIComponent(ticket)}&season=${season}`;
}

export function watchPartySocketUrl(ticket: string, roomId: number): string {
  return `${API_BASE_URL.replace(/^http/, 'ws')}/watch-party/ws?ticket=${encodeURIComponent(ticket)}&room_id=${roomId}`;
}

export function gamecastSocketUrl(ticket: string, gameId: string): string {
  return `${API_BASE_URL.replace(/^http/, 'ws')}/nfl/gamecast/ws?ticket=${encodeURIComponent(ticket)}&game_id=${encodeURIComponent(gameId)}`;
}

// Sends a local file as one multipart field. Expo's fetch (the global
// fetch in this SDK) can't send React Native's { uri, name, type } form
// parts ("Unsupported FormDataPart implementation"), and the legacy native
// uploadAsync hung with no answer; an expo-file-system File is the form
// part Expo's fetch is built to send (its name, MIME type and bytes).
// Capped at 10 minutes (Railway's own cap is 15) so a dropped connection
// shows an error instead of spinning forever.
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

async function uploadFile(
  url: string,
  uri: string,
  field: string,
  headers?: Record<string, string>,
): Promise<{ status: number; body: string }> {
  const { File } = await import('expo-file-system');
  const form = new FormData();
  form.append(field, new File(uri) as unknown as Blob);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: 'POST', headers, body: form, signal: controller.signal });
    return { status: res.status, body: await res.text() };
  } catch (e) {
    if (controller.signal.aborted) throw new ApiError(0, 'The upload took too long. Check your connection and try again.');
    if (isNetworkFailure(e)) throw new ApiError(0, OFFLINE_MESSAGE);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function uploadError(status: number, body: string): ApiError {
  let detail = `Upload failed (${status})`;
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed?.detail === 'string') detail = parsed.detail;
  } catch {
    // Not JSON.
  }
  return new ApiError(status, detail);
}

const ok = (status: number) => status >= 200 && status < 300;

// Chat photos go to the web app's Blob store, the one image host the
// backend accepts for chat (backend/app/image_url.py), through a route
// built for the native app (frontend/src/app/api/chat/upload-native).
// `uri` is a local, already-compressed JPEG (lib/chatImage.ts).
export async function uploadChatImage(uri: string): Promise<string> {
  const res = await uploadFile(
    `${WEB_BASE_URL}/api/chat/upload-native`,
    uri,
    'file',
    sessionToken ? { Authorization: `Bearer ${sessionToken}` } : undefined,
  );
  if (!ok(res.status)) throw new ApiError(res.status, `Upload failed (${res.status})`);
  const { url } = JSON.parse(res.body) as { url: string };
  return url;
}

// Posts a video to a chat (backend POST /chat/conversations/{id}/video),
// straight to the backend with a chat_upload ticket like a chug upload.
// The backend converts it and sends the message itself, so it also
// arrives over the chat socket. The response is a space every ~20s while
// it converts, then one JSON line.
export async function postChatVideo(
  conversationId: number,
  uri: string,
  body: string,
  replyToId: number | null,
): Promise<ChatMessage> {
  const { ticket } = await request<{ ticket: string }>('/auth/ticket?purpose=chat_upload', { method: 'POST' });
  const { File } = await import('expo-file-system');
  const form = new FormData();
  form.append('video', new File(uri) as unknown as Blob);
  form.append('body', body);
  if (replyToId !== null) form.append('reply_to_id', String(replyToId));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${API_BASE_URL}/chat/conversations/${conversationId}/video?ticket=${encodeURIComponent(ticket)}`, {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
    text = await res.text();
  } catch (e) {
    if (controller.signal.aborted) throw new ApiError(0, 'The upload took too long. Check your connection and try again.');
    if (isNetworkFailure(e)) throw new ApiError(0, OFFLINE_MESSAGE);
    throw e;
  } finally {
    clearTimeout(timer);
  }
  if (!ok(res.status)) throw uploadError(res.status, text);
  const last = text.trim().split('\n').pop() ?? '';
  const data = JSON.parse(last) as { message?: ChatMessage; error?: string; status?: number };
  if (!data.message) throw new ApiError(data.status ?? 500, data.error ?? 'Something went wrong posting that video.');
  return data.message;
}

// Player-card photos (2026-10) go straight to the backend, into its private
// bucket — never a public host. Yours, or anyone's if you're commissioner.
export async function uploadCardPhoto(ownerId: number, uri: string): Promise<void> {
  const res = await uploadFile(
    `${API_BASE_URL}/owners/${ownerId}/card-photo`,
    uri,
    'photo',
    sessionToken ? { Authorization: `Bearer ${sessionToken}` } : undefined,
  );
  if (!ok(res.status)) throw uploadError(res.status, res.body);
}

// Chug videos go straight to the backend (a whole video is too big for
// a Vercel function), authorized by a short-lived chug_upload ticket in
// the URL, same as the web's ChugUpload. The response streams progress
// lines while the video is graded; the last line is the result.
// `ownerId` credits someone else (commissioner only).
export async function uploadChugVideo(uri: string, ownerId?: number): Promise<ChugUploadResult> {
  const { ticket } = await request<{ ticket: string }>('/auth/ticket?purpose=chug_upload', { method: 'POST' });
  const onBehalf = ownerId !== undefined ? `&owner_id=${ownerId}` : '';
  const res = await uploadFile(`${API_BASE_URL}/chug/upload?ticket=${encodeURIComponent(ticket)}${onBehalf}`, uri, 'video');
  if (!ok(res.status)) throw uploadError(res.status, res.body);
  const lines = res.body.split('\n').map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last) throw new ApiError(500, 'Upload failed — empty response');
  const data = JSON.parse(last);
  if (data.error) throw new ApiError(data.status ?? 500, data.message ?? 'Upload failed');
  return data as ChugUploadResult;
}
