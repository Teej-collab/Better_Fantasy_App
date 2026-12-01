import { Image } from 'expo-image';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { ShareButton } from '@/components/ShareSheet';
import { Text } from '@/components/Text';
import { Fonts } from '@/constants/theme';
import { haptics } from '@/lib/haptics';
import type { PlayoffWorld, WorldTeam } from '@/lib/bracketEngine';
import {
  boardSections,
  oneSided,
  placementTitle,
  sideText,
  weeksShort,
  type BoardGame,
  type Geometry,
  type Layout,
  type Tone,
  type Tree,
} from '@/lib/bracketBoard';

// The Bracket tab drawn like a CFP projection graphic (2026-12-01, the
// user's pick from the "Playoff Bracket — SI style" canvas; the web's
// frontend/src/components/bracket/ProjectionBoard.tsx is the two-sided
// twin): every bracket read left to right into its end box (CHAMPION,
// 5th place, Toilet Bowl), then the placement games in words. Boxes fill
// in only with real results (or What-If picks), lib/bracketBoard.ts. A
// bracket wider than the phone (another league's shape) scrolls sideways.

const PHONE: Geometry = { cardW: 132, cardH: 58, slotW: 96, slotH: 46, endW: 82, endH: 100, gapIn: 12, gapOut: 44, connW: 14, stubW: 10 };
const TONES: Record<Tone, { color: string; glow: string; line: string }> = {
  glory: { color: '#39ff14', glow: 'rgba(57,255,20,0.35)', line: 'rgba(245,244,236,0.38)' },
  plain: { color: '#f5f4ec', glow: 'rgba(245,244,236,0.12)', line: 'rgba(245,244,236,0.38)' },
  shame: { color: '#ff7a1a', glow: 'rgba(255,122,26,0.35)', line: 'rgba(255,122,26,0.55)' },
};
// A team without a logo gets its initials on one of these, by team id.
const TILE = ['#2f6bff', '#d63b35', '#7c4ddb', '#15803d', '#b45309', '#0369a1', '#be185d', '#475569', '#0f766e', '#854d0e', '#6d28d9', '#b91c1c'];
const CREAM = '#f5f4ec';
const INK = '#0b0f14';

function initials(name: string): string {
  return name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}

function Logo({ team, size }: { team: WorldTeam; size: number }) {
  const [broken, setBroken] = useState(false);
  if (team.logo_url && !broken) {
    return <Image source={{ uri: team.logo_url }} style={{ width: size, height: size, borderRadius: size * 0.22 }} contentFit="cover" onError={() => setBroken(true)} />;
  }
  return (
    <View style={[styles.tile, { width: size, height: size, borderRadius: size * 0.22, backgroundColor: TILE[team.team_id % TILE.length] }]}>
      <Text style={[styles.tileText, { fontSize: size * 0.44 }]}>{initials(team.team_name)}</Text>
    </View>
  );
}

function Trophy({ color }: { color: string }) {
  return (
    <Svg width={34} height={34} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
      <Path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
      <Path d="M4 22h16" />
      <Path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
      <Path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
      <Path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
    </Svg>
  );
}

function Board({
  layout,
  tree,
  teams,
  records,
  me,
  onTeam,
}: {
  layout: Layout;
  tree: Tree;
  teams: Record<number, WorldTeam>;
  records: Record<number, string>;
  me: number | null;
  onTeam: (team: number) => void;
}) {
  const tone = TONES[tree.tone];
  const endTeam = layout.end.team !== null ? teams[layout.end.team] : null;
  return (
    <View style={{ width: layout.w, height: layout.h }}>
      {layout.conns.map((k, i) => (
        <View
          key={`k${i}`}
          style={{
            position: 'absolute',
            left: k.x,
            top: k.y,
            width: k.w,
            height: k.h,
            borderColor: tone.line,
            borderTopWidth: 2,
            borderBottomWidth: 2,
            borderRightWidth: k.open === 'left' ? 2 : 0,
            borderLeftWidth: k.open === 'right' ? 2 : 0,
            borderTopRightRadius: k.open === 'left' ? 8 : 0,
            borderBottomRightRadius: k.open === 'left' ? 8 : 0,
            borderTopLeftRadius: k.open === 'right' ? 8 : 0,
            borderBottomLeftRadius: k.open === 'right' ? 8 : 0,
          }}
        />
      ))}
      {layout.stubs.map((s, i) => (
        <View key={`s${i}`} style={{ position: 'absolute', left: s.x, top: s.y, width: s.w, height: 2, backgroundColor: tone.line }} />
      ))}
      {layout.boxes.map((b) => {
        const team = b.team !== null ? teams[b.team] : null;
        const place = { left: b.x, top: b.y, width: b.w, height: b.h };
        if (!team) {
          return (
            <View key={b.key} style={[styles.slot, place]}>
              <Text style={styles.slotText}>{b.kind === 'seed' ? `Seed ${b.seed ?? ''}` : b.label}</Text>
              <View style={styles.slotBand} />
            </View>
          );
        }
        const mine = b.team === me;
        const record = records[team.team_id]?.replace(' proj.', '');
        return (
          <Pressable
            key={b.key}
            onPress={() => {
              haptics.tap();
              onTeam(team.team_id);
            }}
            accessibilityRole="button"
            accessibilityLabel={`${b.seed ? `${b.seed} seed, ` : ''}${team.name}, ${team.team_name}. See their path`}
            style={[styles.card, place, mine && styles.cardMine]}>
            <View style={styles.cardTop}>
              {b.seed !== null && <Text style={styles.seed}>{b.seed}</Text>}
              <Logo team={team} size={26} />
              {b.w >= 120 && record ? <Text style={styles.record}>{record}</Text> : null}
            </View>
            <View style={styles.band}>
              <Text style={styles.bandText} numberOfLines={1}>
                {team.name}
              </Text>
            </View>
          </Pressable>
        );
      })}
      <View
        style={[
          styles.end,
          { left: layout.end.x, top: layout.end.y, width: layout.end.w, height: layout.end.h, borderColor: tone.color, shadowColor: tone.color },
        ]}>
        <View style={styles.endBody}>
          {endTeam ? (
            <>
              <Logo team={endTeam} size={34} />
              <Text style={styles.endName} numberOfLines={1}>
                {endTeam.name}
              </Text>
            </>
          ) : (
            <Trophy color={tone.color} />
          )}
        </View>
        <View style={[styles.endBand, { backgroundColor: tone.color }]}>
          <Text style={styles.endLabel} numberOfLines={1} adjustsFontSizeToFit>
            {tree.endLabel}
          </Text>
        </View>
      </View>
    </View>
  );
}

export function ProjectionBoard({
  world,
  games,
  teams,
  records,
  me,
  season,
  week,
  whatIf,
  onTeam,
}: {
  world: PlayoffWorld;
  games: BoardGame[];
  teams: Record<number, WorldTeam>;
  records: Record<number, string>;
  me: number | null;
  season: number;
  /** The last week played: "Projected after Week N". */
  week: number | null;
  /** Showing a What-If world rather than reality. */
  whatIf: boolean;
  onTeam: (team: number) => void;
}) {
  const { width } = useWindowDimensions();
  const room = width - 32;
  const { trees, placements } = useMemo(() => boardSections(games), [games]);
  const byCode = useMemo(() => new Map(games.map((g) => [g.code, g])), [games]);
  const name = (t: number) => teams[t]?.name ?? '?';
  const projected = world.status === 'projected';
  const firstRound = weeksShort(games.find((g) => g.round === 1)?.weeks ?? []);

  return (
    <View style={styles.wrap}>
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <Text style={styles.title}>
            <Text style={styles.titleGreen}>{projected ? 'Bracket' : 'The bracket'}</Text>
            {projected && week ? ` after Wk ${week}` : ''}
          </Text>
          {!whatIf && <ShareButton shareRef={{ kind: 'bracket', season }} title={`${season} bracket`} />}
        </View>
        <View style={styles.badgeRow}>
          <View style={[styles.badge, { backgroundColor: whatIf ? '#39ff14' : projected ? '#ffb000' : CREAM }]}>
            <Text style={styles.badgeText}>{whatIf ? 'WHAT-IF' : projected ? 'PROJECTED' : 'LIVE'}</Text>
          </View>
          <Text style={styles.badgeNote}>
            {whatIf
              ? 'Your what-if world. Picked games fill in.'
              : projected
                ? `If the season ended today.${world.regular_season_last_week ? ` Seeds lock after Week ${world.regular_season_last_week}.` : ''}`
                : 'Real seeds, real results.'}
          </Text>
        </View>
      </View>

      {trees.map((tree, i) => {
        const tone = TONES[tree.tone];
        const layout = oneSided(tree, games, PHONE);
        const board = <Board layout={layout} tree={tree} teams={teams} records={records} me={me} onTeam={onTeam} />;
        return (
          <View key={tree.root.code} style={styles.section}>
            <View style={styles.sectionHead}>
              <Text style={[styles.sectionTitle, { color: tone.color }]}>{tree.title}</Text>
              <Text style={styles.sectionSub}>{tree.take === 'loser' ? 'Losers advance' : `${i === 0 ? firstRound : ''}${i === 0 ? ' → ' : ''}${weeksShort(tree.root.weeks)}`}</Text>
            </View>
            {layout.w > room ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {board}
              </ScrollView>
            ) : (
              board
            )}
            {tree.take === 'loser' && <Text style={styles.note}>Lose to move on. The Toilet Bowl’s loser finishes last.</Text>}
          </View>
        );
      })}

      {placements.length > 0 && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Placement games</Text>
          {placements.map((g) => (
            <View key={g.code} style={styles.placement}>
              <View style={styles.placementHead}>
                <Text style={styles.placementTitle}>{placementTitle(g)}</Text>
                <Text style={styles.placementWeeks}>{weeksShort(g.weeks)}</Text>
              </View>
              <View style={styles.placementRow}>
                <Text style={styles.placementSide}>{sideText(g, 0, byCode, name)}</Text>
                <Text style={styles.vs}>VS</Text>
                <Text style={[styles.placementSide, styles.placementRight]}>{sideText(g, 1, byCode, name)}</Text>
              </View>
              {g.settled && g.winner !== null && <Text style={styles.won}>{name(g.winner)} won</Text>}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16, gap: 26 },
  header: { gap: 8 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { flex: 1, fontFamily: Fonts.display, fontSize: 32, lineHeight: 36, color: CREAM, textTransform: 'uppercase' },
  titleGreen: { color: '#39ff14' },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  badge: { borderRadius: 4, paddingHorizontal: 7, paddingVertical: 2 },
  badgeText: { fontFamily: Fonts.display, fontSize: 13, letterSpacing: 1, color: INK },
  badgeNote: { flex: 1, fontSize: 13, color: 'rgba(245,244,236,0.78)' },
  section: { gap: 10 },
  sectionHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
  sectionTitle: { fontFamily: Fonts.display, fontSize: 20, letterSpacing: 0.8, textTransform: 'uppercase', color: CREAM },
  sectionSub: { fontSize: 12, color: 'rgba(245,244,236,0.7)' },
  note: { fontSize: 12.5, lineHeight: 17, color: 'rgba(245,244,236,0.8)' },
  card: { position: 'absolute', borderRadius: 8, overflow: 'hidden', backgroundColor: '#18202b', borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)' },
  cardMine: { borderWidth: 2, borderColor: '#39ff14' },
  cardTop: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 8 },
  seed: { minWidth: 18, fontFamily: Fonts.display, fontSize: 22, color: CREAM },
  record: { marginLeft: 'auto', fontFamily: Fonts.display, fontSize: 14, color: 'rgba(245,244,236,0.85)' },
  band: { height: 18, justifyContent: 'center', paddingHorizontal: 8, backgroundColor: CREAM },
  bandText: { fontFamily: Fonts.display, fontSize: 12, letterSpacing: 0.5, color: INK, textTransform: 'uppercase' },
  tile: { alignItems: 'center', justifyContent: 'center' },
  tileText: { fontFamily: Fonts.display, color: '#ffffff' },
  slot: { position: 'absolute', borderRadius: 8, overflow: 'hidden', borderWidth: 1, borderStyle: 'dashed', borderColor: 'rgba(245,244,236,0.3)', backgroundColor: '#10151c' },
  slotText: { flex: 1, textAlign: 'center', textAlignVertical: 'center', paddingTop: 10, paddingHorizontal: 4, fontSize: 10, fontWeight: '700', color: 'rgba(245,244,236,0.66)' },
  slotBand: { height: 14, backgroundColor: 'rgba(245,244,236,0.12)' },
  end: { position: 'absolute', borderRadius: 10, borderWidth: 2, overflow: 'hidden', backgroundColor: '#10151c', shadowOpacity: 0.5, shadowRadius: 12, shadowOffset: { width: 0, height: 0 } },
  endBody: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 4 },
  endName: { fontFamily: Fonts.display, fontSize: 13, color: CREAM, textTransform: 'uppercase' },
  endBand: { paddingVertical: 4, paddingHorizontal: 2, alignItems: 'center' },
  endLabel: { fontFamily: Fonts.display, fontSize: 13, letterSpacing: 0.5, color: INK, textTransform: 'uppercase' },
  placement: { gap: 6, borderRadius: 10, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', backgroundColor: '#141a22', paddingHorizontal: 12, paddingVertical: 10 },
  placementHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  placementTitle: { fontFamily: Fonts.display, fontSize: 15, letterSpacing: 0.5, color: '#39ff14', textTransform: 'uppercase' },
  placementWeeks: { fontSize: 11, color: 'rgba(245,244,236,0.65)' },
  placementRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  placementSide: { flex: 1, fontSize: 12.5, lineHeight: 17, color: 'rgba(245,244,236,0.9)' },
  placementRight: { textAlign: 'right' },
  vs: { fontFamily: Fonts.display, fontSize: 13, color: 'rgba(245,244,236,0.62)' },
  won: { fontSize: 12, fontWeight: '700', color: '#39ff14' },
});
