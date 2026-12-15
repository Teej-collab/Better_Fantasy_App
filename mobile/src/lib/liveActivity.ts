import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

import { api } from '@/lib/api';
import { canUseWidgets } from '@/lib/homeWidget';
import { deviceId } from '@/lib/pushRegistration';
import { gameView } from '@/lib/playoffGame';
import type { YourWeek } from '@/lib/types';
import { initialsFor, syncTeamLogos, widgetAssetDir } from '@/lib/widgetAssets';
import type { MatchupActivityProps } from '@/widgets/MatchupActivity';

// Your matchup on the Lock Screen and in the Dynamic Island (2026-10).
//
// - Starts on its own when you open the app while your matchup is live
//   (iOS only lets the app start one while it's open). The backend can
//   also start it at kickoff with the device's push-to-start token
//   (iOS 17.2+), so you don't have to open the app at all.
// - The app updates it while it's open; the backend pushes updates the
//   rest of the time (backend/app/domain/live_activity.py) using the
//   token each Live Activity hands us, which we register here.
// - Ends when the matchup is final (the result stays up for a while).
// - One per league with a game on (2026-12-15, a league member's ask:
//   "look at other leagues"). iOS stacks them on the Lock Screen; a Live
//   Activity can't be swiped through like pages.
// - Settings → Notifications → "Live score on Lock Screen" turns it off.

export const canUseLiveActivities = canUseWidgets && Platform.OS === 'ios';

const SETTING_KEY = 'wl:live-activity';

export async function liveActivityEnabled(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(SETTING_KEY)) !== 'off';
  } catch {
    return true;
  }
}

type Factory = typeof import('@/widgets/MatchupActivity').default;
type Activity = ReturnType<Factory['start']>;

function factory(): Factory | null {
  if (!canUseLiveActivities) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return (require('@/widgets/MatchupActivity') as typeof import('@/widgets/MatchupActivity')).default;
  } catch {
    return null;
  }
}

function widgets(): typeof import('expo-widgets') | null {
  if (!canUseLiveActivities) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-widgets') as typeof import('expo-widgets');
  } catch {
    return null;
  }
}

export function activityPropsFor(week: YourWeek | null, leagueName: string | null = null): MatchupActivityProps | null {
  const m = week?.matchup ?? null;
  if (!week || !m) return null;
  const myLeft = m.my_yet_to_play + m.my_in_play;
  const oppLeft = m.opponent_yet_to_play + m.opponent_in_play;
  const state: MatchupActivityProps['state'] = !m.started
    ? 'pre'
    : m.my_in_play + m.opponent_in_play > 0
      ? 'live'
      : myLeft + oppLeft === 0
        ? 'final'
        : 'between';
  const round = (n: number | null) => Math.round((n ?? 0) * 10) / 10;
  // A playoff game spanning weeks: the combined score big, the game's
  // projection, and the round (lib/playoffGame.ts). Mirrors the backend's
  // props_for in app/domain/live_activity.py.
  const g = gameView(m);
  return {
    state,
    week: week.week,
    round: g.game ? `${g.game.label} · Wk ${g.game.leg} of ${g.game.legs}` : null,
    leagueName,
    myName: week.team_name,
    oppName: m.opponent_team_name || 'Opponent',
    myScore: round(g.myScore),
    oppScore: round(g.oppScore),
    myWeekScore: g.weekLine ? round(m.my_score) : null,
    oppWeekScore: g.weekLine ? round(m.opponent_score) : null,
    myProjected: round(g.myProjected),
    oppProjected: round(g.oppProjected),
    myLeft,
    oppLeft,
    winProbability: m.win_probability !== null ? Math.round(m.win_probability) : null,
    matchupId: m.matchup_id,
    updatedAt: Date.now(),
    myTeamId: week.team_id,
    oppTeamId: m.opponent_team_id,
    // Initials only when there's no picture: they sit behind the logo, and a
    // see-through logo would show them.
    myInitials: m.my_logo_url ? '' : initialsFor(m.my_owner_name ?? week.team_name),
    oppInitials: m.opponent_logo_url ? '' : initialsFor(m.opponent_owner_name ?? m.opponent_team_name),
    logoDir: widgetAssetDir(),
    // The backend adds the latest touchdown; the app doesn't track plays.
    lastPlay: null,
    moment: null,
  };
}

// Activity ids whose push token we've already handed the backend.
const registered = new Set<string>();
// What each running activity follows (props are kept on the activity, not
// readable back), kept across launches: activity id → league and matchup.
type Followed = { leagueId: number | null; matchupId: number };
const MAP_KEY = 'wl:live-activity-map';
let followed: Record<string, Followed> | null = null;
// The last props each activity was given, to skip unchanged updates.
const lastSignature = new Map<string, string>();

async function followedMap(): Promise<Record<string, Followed>> {
  if (followed) return followed;
  try {
    followed = JSON.parse((await AsyncStorage.getItem(MAP_KEY)) ?? '{}') as Record<string, Followed>;
  } catch {
    followed = {};
  }
  return followed;
}

async function saveFollowed(): Promise<void> {
  await AsyncStorage.setItem(MAP_KEY, JSON.stringify(followed ?? {})).catch(() => {});
}

async function registerActivity(activity: Activity, follows?: Followed) {
  const id = activity.getId();
  const map = await followedMap();
  if (follows) {
    map[id] = follows;
    await saveFollowed();
  }
  const send = async (token: string | null) => {
    const device = await deviceId();
    if (!token || !device) return;
    const known = map[id];
    const res = await api.registerLiveActivityToken({
      kind: 'activity',
      token,
      device_id: device,
      activity_id: id,
      matchup_id: known?.matchupId,
      league_id: known?.leagueId ?? undefined,
      asset_dir: widgetAssetDir() ?? undefined,
    });
    registered.add(id);
    // A remotely started activity: the backend says which game it is.
    if (!known && res?.matchup_id != null) {
      map[id] = { leagueId: res.league_id ?? null, matchupId: res.matchup_id };
      await saveFollowed();
    }
  };
  activity.addPushTokenListener((e) => void send(e.pushToken).catch(() => {}));
  if (!registered.has(id)) await send(await activity.getPushToken()).catch(() => {});
}

type LeagueWeek = { leagueId: number | null; leagueName: string | null; week: YourWeek };

// Every league's week, or just the active league's when /me/weeks isn't
// there (an older backend) or fails.
async function leagueWeeks(week: YourWeek | null): Promise<LeagueWeek[]> {
  try {
    const res = await api.myWeeks();
    return res.leagues.map((l) => ({ leagueId: l.league_id, leagueName: l.league_name, week: l.week }));
  } catch {
    return week ? [{ leagueId: null, leagueName: null, week }] : [];
  }
}

let syncing = false;

/**
 * Called whenever /me/week loads. Starts, updates or ends a Live Activity
 * for each of your leagues to match. Safe to call often: unchanged
 * matchups are skipped.
 */
export async function syncLiveActivity(week: YourWeek | null): Promise<void> {
  const f = factory();
  if (!f || syncing) return;
  syncing = true;
  try {
    await sync(f, week);
  } finally {
    syncing = false;
  }
}

async function sync(f: Factory, week: YourWeek | null): Promise<void> {
  if (!(await liveActivityEnabled())) {
    if (f.getInstances().length) await endAll();
    return;
  }
  const map = await followedMap();
  const wanted = new Map<number, { lw: LeagueWeek; props: MatchupActivityProps }>();
  for (const lw of await leagueWeeks(week)) {
    const props = activityPropsFor(lw.week, lw.leagueName);
    if (props) wanted.set(props.matchupId, { lw, props });
  }

  // Started remotely by the backend, or after a relaunch: make sure the
  // backend has its token (and tells us what it follows).
  for (const a of f.getInstances()) {
    if (!registered.has(a.getId())) await registerActivity(a).catch(() => {});
  }

  const running = new Map<number, Activity>();
  let unknown = 0;
  for (const a of f.getInstances()) {
    const follows = map[a.getId()];
    if (!follows) {
      unknown += 1;
      continue;
    }
    const want = wanted.get(follows.matchupId);
    // Last week's game, or a league you've left: it ends now.
    if (!want) {
      await a.end('immediate').catch(() => {});
      void api.endLiveActivity({ activity_id: a.getId() }).catch(() => {});
      delete map[a.getId()];
      continue;
    }
    if (running.has(follows.matchupId)) {
      // Two for one game: keep one.
      await a.end('immediate').catch(() => {});
      void api.endLiveActivity({ activity_id: a.getId() }).catch(() => {});
      delete map[a.getId()];
      continue;
    }
    running.set(follows.matchupId, a);
  }
  await saveFollowed();

  for (const [matchupId, { lw, props }] of wanted) {
    const a = running.get(matchupId);
    if (a) {
      if (props.state === 'final') {
        await a.end('default', props).catch(() => {});
        delete map[a.getId()];
        await saveFollowed();
        continue;
      }
      const { updatedAt: _ignored, ...rest } = props;
      const signature = JSON.stringify(rest);
      if (lastSignature.get(a.getId()) === signature) continue;
      lastSignature.set(a.getId(), signature);
      await a.update(props).catch(() => {});
      continue;
    }
    // Only start once games are underway — not hours ahead. An activity we
    // can't place yet may be this one, started remotely: wait for it
    // rather than show the game twice.
    if (props.state !== 'live' || unknown > 0) continue;
    // Logos onto the phone first, so they're there from the first frame.
    await syncTeamLogos([
      { teamId: lw.week.team_id, url: lw.week.matchup?.my_logo_url },
      { teamId: lw.week.matchup?.opponent_team_id, url: lw.week.matchup?.opponent_logo_url },
    ]).catch(() => {});
    try {
      const activity = f.start(props, `weekendleague://matchup/${props.matchupId}`);
      const { updatedAt: _ignored, ...rest } = props;
      lastSignature.set(activity.getId(), JSON.stringify(rest));
      await registerActivity(activity, { leagueId: lw.leagueId, matchupId });
    } catch {
      // Live Activities turned off for the app in iPhone Settings, or iOS refused.
    }
  }
}

/** Hands the backend this device's push-to-start token, once it's available. */
export function listenForPushToStart(): () => void {
  const w = widgets();
  if (!w) return () => {};
  const sub = w.addPushToStartTokenListener((e) => {
    void (async () => {
      if (!(await liveActivityEnabled())) return;
      const device = await deviceId();
      if (!device) return;
      await api.registerLiveActivityToken({ kind: 'start', token: e.activityPushToStartToken, device_id: device, asset_dir: widgetAssetDir() ?? undefined });
    })().catch(() => {});
  });
  return () => sub.remove();
}

/** Ends every Live Activity and tells the backend to stop (sign-out, or the setting turned off). */
export async function endAll(): Promise<void> {
  const f = factory();
  for (const a of f?.getInstances() ?? []) await a.end('immediate').catch(() => {});
  registered.clear();
  followed = {};
  await saveFollowed();
  lastSignature.clear();
  const device = await deviceId();
  if (device) await api.endLiveActivity({ device_id: device }).catch(() => {});
}

export async function setLiveActivityEnabled(on: boolean): Promise<void> {
  await AsyncStorage.setItem(SETTING_KEY, on ? 'on' : 'off').catch(() => {});
  if (!on) await endAll();
}
