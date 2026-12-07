// First, so a showreel recording's demo clock is in place before anything
// reads the time (lib/demoClock.ts; does nothing in a real build).
import '@/lib/demoClock';
import { Anton_400Regular } from '@expo-google-fonts/anton';
import { BigShoulders_700Bold, BigShoulders_800ExtraBold, BigShoulders_900Black } from '@expo-google-fonts/big-shoulders';
import { Geist_400Regular, Geist_500Medium, Geist_600SemiBold, Geist_700Bold } from '@expo-google-fonts/geist';
import { GeistMono_500Medium, GeistMono_700Bold } from '@expo-google-fonts/geist-mono';
import {
  IBMPlexSans_400Regular,
  IBMPlexSans_500Medium,
  IBMPlexSans_600SemiBold,
  IBMPlexSans_700Bold,
} from '@expo-google-fonts/ibm-plex-sans';
import { Oswald_500Medium, Oswald_600SemiBold, Oswald_700Bold } from '@expo-google-fonts/oswald';
import { Satisfy_400Regular } from '@expo-google-fonts/satisfy';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { DarkTheme, router, Stack, ThemeProvider, usePathname, useRootNavigationState, type Href } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { AppTickerBar } from '@/components/AppTickerBar';
import { HoneycombBackground } from '@/components/HoneycombBackground';
import { IntroOverlay } from '@/components/IntroOverlay';
import { AboutYou } from '@/components/AboutYou';
import { LaunchPicker } from '@/components/LaunchPicker';
import { NewHereTourHost } from '@/components/tour/NewHereTour';
import { OfflineBanner } from '@/components/OfflineBanner';
import { Colors, OwnersBox } from '@/constants/theme';
import { startErrorReporter, useScreenTracking } from '@/lib/analytics';
import { applyUpdateOnLaunch } from '@/lib/appUpdates';
import { AuthProvider, useAuth } from '@/lib/auth';
import { takeReturnTo, takeSkipIntro } from '@/lib/appearance';
import { AWAY_RESET_MS, openedByLinkRecently } from '@/lib/freshStart';
import { ChatSocketProvider } from '@/lib/chatSocket';
import { takeLinkForAfterSignIn } from '@/lib/inviteLinks';
import { queryClient, queryPersister, useMe } from '@/lib/queries';
import { lockPortrait } from '@/lib/orientation';
import { ScreenFocusProvider } from '@/lib/screenFocus';

SplashScreen.preventAutoHideAsync();
// Portrait everywhere but the Lounge's full-screen TV (lib/orientation.ts).
void lockPortrait();
// Uncaught JavaScript errors go to Admin > Errors, like the web's.
startErrorReporter();
// A new update runs on this open, not the next one (lib/appUpdates.ts).
void applyUpdateOnLaunch();

const theme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    // Screens are see-through so the honeycomb behind the navigator
    // shows, like the web's fixed CinematicHoneycombBackground.
    background: 'transparent',
    card: Colors.surface,
    border: Colors.border,
    primary: Colors.accent,
    text: Colors.text,
  },
};

// The web shows its "This Week, Live" ticker strip on every page but
// Home, Chat and the signed-out pages. Tabs pin their own
// (components/TabFrame.tsx); every other screen gets it here, pinned
// under the header.
const NO_TICKER = /^(\(tabs\)|sign-in|chat\/|watch-party\/|lounge-room\/|lounge$)/;

function withTickerBar({ route, children }: { route: { name: string }; children: ReactNode }) {
  // The tabs draw their own banner and ticker (components/TabFrame.tsx).
  if (route.name === '(tabs)') return <>{children}</>;
  // Lets anything on this screen pause its animations and polling while
  // another screen covers it (lib/screenFocus.tsx).
  return (
    <ScreenFocusProvider>
      <View style={{ flex: 1 }}>
        <OfflineBanner />
        {!NO_TICKER.test(route.name) && <AppTickerBar nflOnly={route.name.startsWith('start/')} />}
        <View style={{ flex: 1 }}>{children}</View>
      </View>
    </ScreenFocusProvider>
  );
}

function RootStack() {
  const { token } = useAuth();
  useScreenTracking(Boolean(token));
  // The intro plays once per cold launch for a signed-in owner — a
  // relaunch after the app was closed, like the web's page load. Decided
  // once the saved session is known; signing in later doesn't replay it.
  // A reload to apply a setting (lib/appearance.ts) skips it.
  const [intro, setIntro] = useState<'pending' | 'playing' | 'done'>(() => (takeSkipIntro() ? 'done' : 'pending'));
  // Back to the screen a settings reload came from (lib/appearance.ts).
  const [returnTo] = useState(takeReturnTo);
  const navReady = Boolean(useRootNavigationState()?.key);
  if (intro === 'pending' && token !== undefined) setIntro(token ? 'playing' : 'done');
  const me = useMe(Boolean(token)).data;
  const displayName = me?.display_name ?? null;
  // A cold open's intro reveals the league picker (components/LaunchPicker.tsx),
  // drawn over the tabs from the start so the bloom opens onto it, not a
  // league — unless a notification or link already opened something
  // specific. Only when there's a choice to make: no league yet
  // (Join/Create) or two or more. In exactly one, the intro opens
  // straight onto its Home. Waits for /auth/me (the intro is still
  // playing over it) so the picker never flashes up and away.
  const [picker, setPicker] = useState(false);
  // A widget, link or notification that launched the app (lib/freshStart.ts)
  // lands a moment after this first check, so ask whether one did rather
  // than waiting to see the path change.
  if (intro === 'pending' && token && !openedByLinkRecently(10_000)) setPicker(true);
  const pathname = usePathname();
  if (picker && (pathname !== '/' || me?.league_count === 1)) setPicker(false);

  // Back after 30+ minutes away without the app being closed (iOS keeps it
  // suspended until it needs the memory): start fresh — Home, new data and
  // the full intro — unless a notification or link just opened something.
  const backgroundAt = useRef<number | null>(null);
  useEffect(() => {
    if (!token) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        backgroundAt.current = Date.now();
        return;
      }
      if (state !== 'active' || backgroundAt.current === null) return;
      const away = Date.now() - backgroundAt.current;
      backgroundAt.current = null;
      if (away < AWAY_RESET_MS) return;
      // Give a notification tap or link a moment to land first. iOS can
      // hand over the tap well after the app is active again; 400ms
      // missed some and sent them Home (2026-11-10).
      setTimeout(() => {
        if (openedByLinkRecently()) return;
        if (router.canDismiss()) router.dismissAll();
        router.navigate('/');
        void queryClient.invalidateQueries();
        setIntro('playing');
      }, 1200);
    });
    return () => sub.remove();
  }, [token]);
  const [fontsLoaded] = useFonts({
    Oswald_500Medium,
    Oswald_600SemiBold,
    Oswald_700Bold,
    IBMPlexSans_400Regular,
    IBMPlexSans_500Medium,
    IBMPlexSans_600SemiBold,
    IBMPlexSans_700Bold,
    GeistMono_500Medium,
    GeistMono_700Bold,
    Anton_400Regular,
    Satisfy_400Regular,
    // Only the Owners Box look uses these (constants/theme.ts Fonts).
    ...(OwnersBox ? { BigShoulders_700Bold, BigShoulders_800ExtraBold, BigShoulders_900Black, Geist_400Regular, Geist_500Medium, Geist_600SemiBold, Geist_700Bold } : {}),
  });
  const ready = token !== undefined && fontsLoaded;

  // An invite link tapped while signed out opens once you've signed in
  // (lib/inviteLinks.ts); one tapped while signed in already opened.
  const [wasSignedIn, setWasSignedIn] = useState<boolean | null>(null);
  if (token !== undefined && wasSignedIn !== Boolean(token)) setWasSignedIn(Boolean(token));
  useEffect(() => {
    if (wasSignedIn === null) return;
    const link = takeLinkForAfterSignIn();
    if (wasSignedIn && link && link !== pathname) router.push(link as Href);
    // Only on sign-in/out, not on every navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wasSignedIn]);

  useEffect(() => {
    if (!returnTo || !token || !ready || !navReady) return;
    // Once the tabs exist, rebuild the path to it (Settings, then the
    // page) so Back works: pushed straight away it became the only screen,
    // with no way back (2026-10-28).
    const id = setTimeout(() => {
      router.push('/settings');
      if (returnTo !== '/settings') router.push(returnTo as Href);
    }, 250);
    return () => clearTimeout(id);
  }, [returnTo, token, ready, navReady]);

  useEffect(() => {
    // Keep the splash up until the fonts are in and we know whether
    // there's a saved session, so a signed-in launch never flashes the
    // sign-in screen or a system font.
    if (ready) SplashScreen.hideAsync();
  }, [ready]);

  if (!ready) return null;

  return (
    <>
      <Stack
        screenLayout={withTickerBar}
        screenOptions={{
          // iOS's own header: the system font for titles (Oswald stays
          // for in-page headings) and a chevron-only back button.
          headerStyle: { backgroundColor: Colors.bg },
          headerTintColor: Colors.text,
          headerTitleStyle: { fontSize: 17, fontWeight: '600' },
          headerBackButtonDisplayMode: 'minimal',
          headerShadowVisible: false,
          contentStyle: { backgroundColor: 'transparent' },
        }}>
        <Stack.Protected guard={token !== null}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="matchup/[id]" options={{ title: 'Matchup', headerBackTitle: 'Back' }} />
          <Stack.Screen name="chat/[id]" options={{ title: 'Chat', headerBackTitle: 'Chat' }} />
          <Stack.Screen name="chat/new" options={{ title: 'New Message', presentation: 'modal' }} />
          <Stack.Screen name="chat/info" options={{ title: 'Chat Info' }} />
          <Stack.Screen name="free-agents" options={{ title: 'Free Agents', headerBackTitle: 'Back' }} />
          <Stack.Screen name="waivers" options={{ title: 'My claims', headerBackTitle: 'Players' }} />
          <Stack.Screen name="waiver-history" options={{ title: 'Past claims', headerBackTitle: 'My claims' }} />
          <Stack.Screen name="trending" options={{ title: 'Trending', headerBackTitle: 'Players' }} />
          <Stack.Screen name="player/[id]" options={{ title: 'Player', headerBackTitle: 'Back' }} />
          <Stack.Screen name="draft" options={{ title: 'Draft Room', headerBackTitle: 'Home' }} />
          <Stack.Screen name="recap/[season]/[week]" options={{ title: 'Recap' }} />
          <Stack.Screen name="admin/recaps" options={{ title: 'Recaps', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/ai-costs" options={{ title: 'AI Costs', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/waitlist" options={{ title: 'Waitlist', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/inbox" options={{ title: 'Inbox', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/overview" options={{ title: 'Charts & health', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="gamecast/index" options={{ title: 'Gamecast' }} />
          <Stack.Screen name="gamecast/[id]" options={{ title: 'Gamecast', headerBackTitle: 'Back' }} />
          <Stack.Screen name="chug" options={{ title: 'Chug', headerBackTitle: 'Back' }} />
          <Stack.Screen name="owner/[id]" options={{ title: 'Owner', headerBackTitle: 'Back' }} />
          <Stack.Screen name="team/[id]" options={{ title: 'Team', headerBackTitle: 'Back' }} />
          <Stack.Screen name="awards/[season]" options={{ title: 'Awards', headerBackTitle: 'History' }} />
          <Stack.Screen name="cards" options={{ title: 'Player Cards', headerBackTitle: 'History' }} />
          <Stack.Screen name="draft-grades/[season]" options={{ title: 'Draft', headerBackTitle: 'History' }} />
          <Stack.Screen name="trades" options={{ title: 'Trades', headerBackTitle: 'Team' }} />
          <Stack.Screen name="trade-builder" options={{ title: 'Build a Trade', headerBackTitle: 'Trades' }} />
          <Stack.Screen name="trade/[id]" options={{ title: 'Trade', headerBackTitle: 'Trades' }} />
          <Stack.Screen name="keepers" options={{ title: 'Keepers', headerBackTitle: 'War Room' }} />
          <Stack.Screen name="war-room" options={{ title: 'War Room', headerBackTitle: 'Team' }} />
          <Stack.Screen name="draft-queue" options={{ title: 'Your Queue', headerBackTitle: 'War Room' }} />
          <Stack.Screen name="mock-draft" options={{ title: 'Mock Draft', headerBackTitle: 'War Room' }} />
          <Stack.Screen name="kitty" options={{ title: 'League Kitty', headerBackTitle: 'Back' }} />
          <Stack.Screen name="inbox" options={{ title: 'Notifications', headerBackTitle: 'Back' }} />
          <Stack.Screen name="leagues" options={{ title: 'Leagues' }} />
          <Stack.Screen name="whats-new" options={{ title: "What's New", headerBackTitle: 'Back' }} />
          <Stack.Screen name="settings" options={{ title: 'Settings', headerBackTitle: 'Back' }} />
          <Stack.Screen name="glossary" options={{ title: 'Glossary', headerBackTitle: 'Back' }} />
          <Stack.Screen name="playoff-picture" options={{ title: 'Playoff Picture', headerBackTitle: 'Back' }} />
          <Stack.Screen name="analytics" options={{ title: 'Season Analytics', headerBackTitle: 'League' }} />
          <Stack.Screen name="watch-party/[id]" options={{ title: 'Watch Party', headerBackTitle: 'Chat' }} />
          <Stack.Screen name="watch-party/new" options={{ title: 'Start a Party', presentation: 'modal' }} />
          <Stack.Screen name="watch-party/manage/[id]" options={{ title: 'Manage party', presentation: 'modal' }} />
          <Stack.Screen name="lounge-private" options={{ title: 'Private Lounge', headerBackTitle: 'Back' }} />
          <Stack.Screen name="friends" options={{ title: 'Friends', headerBackTitle: 'Back' }} />
          <Stack.Screen name="connect-tv" options={{ title: 'Connect a TV', headerBackTitle: 'Back' }} />
          <Stack.Screen name="tv-remote" options={{ title: 'TV remote', headerBackTitle: 'Back' }} />
          <Stack.Screen name="lounge" options={{ title: 'The Lounge', headerBackTitle: 'Back' }} />
          <Stack.Screen name="punishment-wheel" options={{ title: 'Punishment Wheel', headerBackTitle: 'Back' }} />
          <Stack.Screen name="lounge-room/[slug]" options={{ headerShown: false, presentation: 'fullScreenModal', gestureEnabled: false }} />
          <Stack.Screen name="commissioner/index" options={{ title: 'Commissioner', headerBackTitle: 'Back' }} />
          <Stack.Screen name="commissioner/league" options={{ title: 'League Settings', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/scoring" options={{ title: 'Scoring Rules', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/members" options={{ title: 'Members & Teams', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/calendar" options={{ title: 'Season Calendar', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/waivers" options={{ title: 'Waivers', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/lineup" options={{ title: 'Fix a Lineup', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/corner" options={{ title: 'Commish Corner', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/teams" options={{ title: 'Teams', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/roster" options={{ title: 'Roster & Keepers', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/trades" options={{ title: 'Trades', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/polls" options={{ title: 'Polls', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/rivalries" options={{ title: 'Rivalries', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/chat-filter" options={{ title: 'Chat Filter', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/espn" options={{ title: 'Bring Your League In', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="commissioner/switch" options={{ title: 'Move to The Weekend', headerBackTitle: 'Tools' }} />
          <Stack.Screen name="admin/index" options={{ title: 'Admin', headerBackTitle: 'Back' }} />
          <Stack.Screen name="admin/live" options={{ title: 'Live', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/engagement" options={{ title: 'Engagement', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/navigation" options={{ title: 'Navigation', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/users/index" options={{ title: 'Users', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/users/[id]" options={{ title: 'User', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/leagues/index" options={{ title: 'Leagues', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/leagues/[id]" options={{ title: 'League', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/crashes" options={{ title: 'Crashes', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/errors/index" options={{ title: 'Errors', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/errors/[fp]" options={{ title: 'Error', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/security" options={{ title: 'Security', headerBackTitle: 'Admin' }} />
          <Stack.Screen name="admin/audit" options={{ title: 'Audit Log', headerBackTitle: 'Admin' }} />
        </Stack.Protected>
        <Stack.Protected guard={token === null}>
          <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        </Stack.Protected>
      </Stack>
      {picker && token && me && <LaunchPicker onDismiss={() => setPicker(false)} />}
      {/* Birthday and gender, once (components/AboutYou.tsx). */}
      {token && me?.about_you_needed && intro === 'done' && <AboutYou />}
      {intro === 'playing' && <IntroOverlay displayName={displayName} onDone={() => setIntro('done')} />}
      {/* The New Here tour, once per phone, after the intro and league picker. */}
      <NewHereTourHost ready={intro === 'done' && !picker && !me?.about_you_needed} />
    </>
  );
}

export default function RootLayout() {
  // A different account must never see the previous one's cached data.
  const clearCache = useCallback(() => {
    queryClient.clear();
    void queryPersister.removeClient();
  }, []);

  return (
    <PersistQueryClientProvider client={queryClient} persistOptions={{ persister: queryPersister }}>
      <ThemeProvider value={theme}>
        <AuthProvider onSignOut={clearCache}>
          <ChatSocketProvider>
            <GestureHandlerRootView style={{ flex: 1, backgroundColor: Colors.bg }}>
              <HoneycombBackground />
              <StatusBar style="light" />
              <RootStack />
            </GestureHandlerRootView>
          </ChatSocketProvider>
        </AuthProvider>
      </ThemeProvider>
    </PersistQueryClientProvider>
  );
}
