import { Image } from 'expo-image';
import { router, Stack, useLocalSearchParams, type Href } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Text } from '@/components/Text';
import { Colors, Spacing } from '@/constants/theme';
import { api, WEB_BASE_URL } from '@/lib/api';
import { queryClient, useMe } from '@/lib/queries';

// A shared card's link (…/s/TOKEN) opening the app (2026-11-17): look up
// what it shows and go straight there, switching to its league first.
// Someone outside that league sees the card itself instead. A scenario
// guide (2026-12-01) opens as its cards to swipe through, for everyone,
// with the full Your Path a tap away for the league's members.

type Shared = {
  kind: string;
  league_name: string;
  league_id: number;
  ref: Record<string, string | number>;
  card: { invite_code?: string; join_code?: string; path?: number | null; win?: { paths: unknown[] } | null; names?: string[]; team?: number };
};

function screenFor(s: Shared): Href | null {
  const r = s.ref;
  switch (s.kind) {
    case 'matchup':
      return { pathname: '/matchup/[id]', params: { id: String(r.matchup_id) } };
    case 'recap':
      return { pathname: '/recap/[season]/[week]', params: { season: String(r.season), week: String(r.week) } };
    case 'standings':
      return { pathname: '/league', params: { section: 'standings' } } as unknown as Href;
    case 'power':
      return { pathname: '/league', params: { section: 'powerRankings' } } as unknown as Href;
    case 'awards':
    case 'season_awards':
    case 'champion':
      return { pathname: '/awards/[season]', params: { season: String(r.season) } };
    case 'chug':
      return '/chug' as Href;
    case 'bet':
      return '/bets/league' as Href;
    case 'trade':
      return { pathname: '/trade/[id]', params: { id: String(r.trade_id) } };
    case 'wheel':
      return '/punishment-wheel' as Href;
    case 'player':
      return { pathname: '/player/[id]', params: { id: String(r.player_id) } };
    case 'whatif':
      return { pathname: '/league', params: { section: 'standings', view: 'playoffs', mode: 'whatif', w: String(r.scenario) } } as unknown as Href;
    case 'bracket':
      return { pathname: '/league', params: { section: 'standings', view: 'playoffs' } } as unknown as Href;
    case 'path':
      return { pathname: '/league', params: { section: 'standings', view: 'playoffs', mode: 'path' } } as unknown as Href;
    default:
      return null;
  }
}

export default function SharedLinkScreen() {
  const { token, full } = useLocalSearchParams<{ token: string; full?: string }>();
  const me = useMe().data;
  const [outside, setOutside] = useState<Shared | null>(null);
  const [guide, setGuide] = useState<Shared | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const { width } = useWindowDimensions();

  useEffect(() => {
    if (!token || me === undefined) return;
    let live = true;
    (async () => {
      try {
        const shared = await api.sharedCard(token);
        if (!live) return;
        // A survivor pool: open it if you're in it, else the join box with
        // its code filled in (a stand-alone pool isn't any league's).
        if (shared.kind === 'survivor' && shared.card.join_code) {
          const poolId = Number(shared.ref.pool_id);
          const mine = await api.survivorPool(poolId).then(
            () => true,
            () => false,
          );
          if (!live) return;
          router.replace((mine ? `/survivor/${poolId}` : `/survivor?join=${encodeURIComponent(shared.card.join_code)}`) as Href);
          return;
        }
        // A whole scenario guide: its cards to swipe through.
        if (shared.kind === 'path' && !shared.card.path && (shared.card.win?.paths.length ?? 0) > 0) {
          setGuide(shared);
          return;
        }
        if (shared.kind === 'invite' && shared.card.invite_code) {
          router.replace({ pathname: '/start/join', params: { code: shared.card.invite_code } });
          return;
        }
        // The playoff push (2026-12-02): the league's standings link with
        // ?full=1 opens the full Playoff Picture (builds before this one
        // fall through to Standings below).
        const target: Href | null =
          full === '1' && shared.kind === 'standings' ? ({ pathname: '/playoff-picture', params: { s: token } } as unknown as Href) : screenFor(shared);
        if (!target) {
          setOutside(shared);
          return;
        }
        if (me && me.active_league_id !== shared.league_id) {
          try {
            await api.selectLeague(shared.league_id);
            await queryClient.invalidateQueries();
          } catch {
            // Not in that league: show the card instead.
            if (live) setOutside(shared);
            return;
          }
        }
        if (live) router.replace(target);
      } catch {
        if (live) setError("That link doesn't go anywhere anymore.");
      }
    })();
    return () => {
      live = false;
    };
  }, [token, full, me]);

  async function openPath(shared: Shared) {
    setOpening(true);
    try {
      if (me && me.active_league_id !== shared.league_id) {
        await api.selectLeague(shared.league_id);
        await queryClient.invalidateQueries();
      }
      router.replace(screenFor(shared)!);
    } catch {
      setError(`You're not in ${shared.league_name}.`);
    } finally {
      setOpening(false);
    }
  }

  if (guide) {
    const count = (guide.card.win?.paths.length ?? 0) + 1;
    const cardW = width - 48;
    const who = guide.card.names && guide.card.team !== undefined ? guide.card.names[guide.card.team] : null;
    return (
      <View style={styles.guide}>
        <Stack.Screen options={{ title: who ? `${who}'s scenarios` : 'Scenarios' }} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} snapToInterval={cardW + 12} decelerationRate="fast" contentContainerStyle={{ gap: 12, paddingHorizontal: 24 }}>
          {Array.from({ length: count }, (_, n) => (
            <Image
              key={n}
              source={{ uri: `${WEB_BASE_URL}/s/${token}/image?f=post${n ? `&p=${n}` : ''}` }}
              style={{ width: cardW, aspectRatio: 1080 / 1350, borderRadius: 22 }}
              contentFit="contain"
              transition={150}
              accessibilityLabel={n ? `Path ${n}` : 'The scenario guide'}
            />
          ))}
        </ScrollView>
        <Text style={styles.note}>Swipe for all {count} cards →</Text>
        <Pressable onPress={() => void openPath(guide)} disabled={opening} accessibilityRole="button" style={styles.open}>
          <Text style={styles.openText}>{opening ? 'Opening…' : 'Open Your Path'}</Text>
        </Pressable>
        {error && <Text style={styles.note}>{error}</Text>}
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: outside?.league_name ?? 'Shared' }} />
      {outside ? (
        <View style={styles.card}>
          <Image source={{ uri: `${WEB_BASE_URL}/s/${token}/image?f=post` }} style={styles.image} contentFit="contain" accessibilityLabel={`Shared from ${outside.league_name}`} />
          <Text style={styles.note}>Shared from {outside.league_name}. You&apos;re not in that league.</Text>
        </View>
      ) : error ? (
        <Text style={styles.note}>{error}</Text>
      ) : (
        <ActivityIndicator color={Colors.accent} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.bg, alignItems: 'center', justifyContent: 'center', padding: Spacing.lg },
  card: { width: '100%', gap: Spacing.md, alignItems: 'center' },
  image: { width: '100%', aspectRatio: 1080 / 1350, borderRadius: 22 },
  note: { color: Colors.textSecondary, fontSize: 14, textAlign: 'center' },
  guide: { flex: 1, backgroundColor: Colors.bg, justifyContent: 'center', gap: Spacing.md },
  open: { alignSelf: 'center', minHeight: 48, paddingHorizontal: 24, borderRadius: 24, backgroundColor: Colors.accent, alignItems: 'center', justifyContent: 'center' },
  openText: { color: Colors.bg, fontSize: 15, fontWeight: '800' },
});
