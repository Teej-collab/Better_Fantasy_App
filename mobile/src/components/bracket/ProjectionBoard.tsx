import { Image } from 'expo-image';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

import { ShareButton } from '@/components/ShareSheet';
import { Text } from '@/components/Text';
import { Fonts } from '@/constants/theme';
import { haptics } from '@/lib/haptics';
import type { PlayoffWorld, WorldTeam } from '@/lib/bracketEngine';
import {
  boardSections,
  isLive,
  liveScore,
  oneSided,
  placementTitle,
  roadOf,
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
// twin), alive since the same day ("Living Bracket"): live games show
// running scores and each side's chance to advance (backend
// playoff_live.py), the leader's box lights up, the champion box glows,
// and tapping a team traces its road with everyone else dimmed. Boxes
// fill in only with real results (or What-If picks), lib/bracketBoard.ts.
// A bracket wider than the phone (another league's shape) scrolls sideways.

const PHONE: Geometry = { cardW: 132, cardH: 58, slotW: 96, slotH: 46, endW: 82, endH: 100, gapIn: 12, gapOut: 44, connW: 14, stubW: 10 };
const GREEN = '#39ff14';
const TONES: Record<Tone, { color: string; line: string }> = {
  glory: { color: GREEN, line: 'rgba(245,244,236,0.38)' },
  plain: { color: '#f5f4ec', line: 'rgba(245,244,236,0.38)' },
  shame: { color: '#ff7a1a', line: 'rgba(255,122,26,0.55)' },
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

/** A slow pulse for the LIVE dot and the champion box; still under Reduce Motion. */
function Pulse({ children, style, min = 0.35, ms = 1300 }: { children?: ReactNode; style?: object; min?: number; ms?: number }) {
  const reduced = useReducedMotion();
  const v = useSharedValue(1);
  useEffect(() => {
    if (!reduced) v.value = withRepeat(withTiming(min, { duration: ms }), -1, true);
  }, [reduced, v, min, ms]);
  const animated = useAnimatedStyle(() => ({ opacity: v.value }));
  return <Animated.View style={[style, animated]}>{children}</Animated.View>;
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

type Live = { chances: Record<string, number>; byCode: Map<string, BoardGame> };

function leader(g: BoardGame, chances: Record<string, number>): { team: number; chance: number | null } | null {
  if (!isLive(g) || g.a === null || g.b === null) return null;
  const aLeads = (g.score_a ?? 0) >= (g.score_b ?? 0);
  const ca = chances[g.code];
  return { team: aLeads ? g.a : g.b, chance: ca === undefined ? null : aLeads ? ca : 100 - ca };
}

function Board({
  layout,
  tree,
  teams,
  records,
  me,
  traced,
  road,
  live,
  titleOdds,
  onTrace,
}: {
  layout: Layout;
  tree: Tree;
  teams: Record<number, WorldTeam>;
  records: Record<number, string>;
  me: number | null;
  traced: number | null;
  road: Set<string>;
  live: Live;
  titleOdds: Record<number, number>;
  onTrace: (team: number) => void;
}) {
  const tone = TONES[tree.tone];
  const endTeam = layout.end.team !== null ? teams[layout.end.team] : null;
  const tracing = traced !== null;
  const lit = (code: string) => tracing && road.has(code);
  const rootLead = leader(tree.root, live.chances);
  const endBody = endTeam ? (
    <>
      <Logo team={endTeam} size={34} />
      <Text style={styles.endName} numberOfLines={1}>
        {endTeam.name}
      </Text>
    </>
  ) : tracing && road.has(tree.root.code) && tree.tone === 'glory' && titleOdds[traced!] !== undefined ? (
    <>
      <Text style={styles.endOdds}>{Math.round(titleOdds[traced!])}%</Text>
      <Text style={styles.endOddsLabel}>TITLE ODDS</Text>
    </>
  ) : (
    <>
      <Trophy color={tone.color} />
      {rootLead && (
        <Text style={styles.endOddsLabel} numberOfLines={1}>
          {teams[rootLead.team]?.name} LEADS
        </Text>
      )}
    </>
  );
  return (
    <View style={{ width: layout.w, height: layout.h }}>
      {layout.conns.map((k, i) => {
        const on = lit(k.code);
        const color = on ? GREEN : tone.line;
        return (
          <View
            key={`k${i}`}
            style={{
              position: 'absolute',
              left: k.x,
              top: k.y,
              width: k.w,
              height: k.h,
              borderColor: color,
              borderTopWidth: 2,
              borderBottomWidth: 2,
              borderRightWidth: k.open === 'left' ? 2 : 0,
              borderLeftWidth: k.open === 'right' ? 2 : 0,
              borderTopRightRadius: k.open === 'left' ? 8 : 0,
              borderBottomRightRadius: k.open === 'left' ? 8 : 0,
              borderTopLeftRadius: k.open === 'right' ? 8 : 0,
              borderBottomLeftRadius: k.open === 'right' ? 8 : 0,
              opacity: tracing && !on ? 0.35 : 1,
            }}
          />
        );
      })}
      {layout.stubs.map((s, i) => {
        const g = live.byCode.get(s.code);
        const on = lit(s.code) || (!tracing && !!g && isLive(g));
        return <View key={`s${i}`} style={{ position: 'absolute', left: s.x, top: s.y, width: s.w, height: on ? 3 : 2, backgroundColor: on ? GREEN : tone.line, opacity: tracing && !on ? 0.35 : 1 }} />;
      })}
      {layout.boxes.map((b) => {
        const team = b.team !== null ? teams[b.team] : null;
        const place = { left: b.x, top: b.y, width: b.w, height: b.h };
        if (!team) {
          const g = b.from ? live.byCode.get(b.from) : undefined;
          const lead = g ? leader(g, live.chances) : null;
          if (lead && !tracing) {
            return (
              <View key={b.key} style={[styles.slot, styles.slotLead, place]}>
                <Text style={styles.slotLeadKicker}>LEADING{lead.chance !== null ? ` · ${Math.round(lead.chance)}%` : ''}</Text>
                <Text style={styles.slotLeadName} numberOfLines={1}>
                  {teams[lead.team]?.name}
                </Text>
              </View>
            );
          }
          return (
            <View key={b.key} style={[styles.slot, place, { opacity: tracing && !(b.from && road.has(b.from)) ? 0.4 : 1 }]}>
              <Text style={styles.slotText}>{b.kind === 'seed' ? `Seed ${b.seed ?? ''}` : b.label}</Text>
              <View style={styles.slotBand} />
            </View>
          );
        }
        const isTraced = b.team === traced;
        const score = liveScore(b, live.byCode);
        const g = b.plays ? live.byCode.get(b.plays) : undefined;
        const other = g && score !== null ? ((b.side === 0 ? g.score_b : g.score_a) ?? 0) : null;
        const leading = score !== null && other !== null && score >= other;
        const ca = g ? live.chances[g.code] : undefined;
        const chance = score !== null && ca !== undefined ? (b.side === 0 ? ca : 100 - ca) : null;
        const record = records[team.team_id]?.replace(' proj.', '');
        return (
          <Pressable
            key={b.key}
            onPress={() => {
              haptics.tap();
              onTrace(team.team_id);
            }}
            accessibilityRole="button"
            accessibilityState={{ selected: isTraced }}
            accessibilityLabel={`${b.seed ? `${b.seed} seed, ` : ''}${team.name}, ${team.team_name}${score !== null ? `, ${score.toFixed(1)} points` : ''}. Trace their road`}
            style={[
              styles.card,
              place,
              (isTraced || leading || b.team === me) && { borderWidth: 2, borderColor: isTraced || b.team === me ? GREEN : 'rgba(57,255,20,0.7)' },
              { opacity: tracing && !isTraced ? 0.42 : 1 },
            ]}>
            <View style={styles.cardTop}>
              {b.seed !== null && <Text style={styles.seed}>{b.seed}</Text>}
              <Logo team={team} size={24} />
              {score !== null ? (
                <Text style={[styles.score, { color: leading ? GREEN : 'rgba(245,244,236,0.55)' }]}>{score.toFixed(1)}</Text>
              ) : b.w >= 120 && record ? (
                <Text style={styles.record}>{record}</Text>
              ) : null}
            </View>
            <View style={styles.band}>
              <Text style={styles.bandText} numberOfLines={1}>
                {team.name}
              </Text>
              {chance !== null && <Text style={[styles.bandChance, { color: leading ? '#1f7a0a' : '#6b6f75' }]}>{Math.round(chance)}%</Text>}
            </View>
            {chance !== null && (
              <View style={styles.chanceTrack}>
                <View style={{ width: `${chance}%`, backgroundColor: leading ? GREEN : 'rgba(245,244,236,0.35)' }} />
              </View>
            )}
          </Pressable>
        );
      })}
      <View style={[styles.end, { left: layout.end.x, top: layout.end.y, width: layout.end.w, height: layout.end.h, borderColor: tone.color, shadowColor: tone.color, opacity: tracing && !road.has(tree.root.code) ? 0.4 : 1 }]}>
        {tree.tone === 'glory' ? (
          <Pulse style={styles.endBody} min={0.7} ms={1600}>
            {endBody}
          </Pulse>
        ) : (
          <View style={styles.endBody}>{endBody}</View>
        )}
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
  chances,
  liveWeek,
  titleOdds,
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
  /** Live games' chance that team A advances (backend playoff_live.py). */
  chances: Record<string, number>;
  liveWeek: number | null;
  /** Simulated title odds, by team id. */
  titleOdds: Record<number, number>;
  /** Open a team's path (Your Path). */
  onTeam: (team: number) => void;
}) {
  const { width } = useWindowDimensions();
  const room = width - 32;
  const [traced, setTraced] = useState<number | null>(null);
  const { trees, placements } = useMemo(() => boardSections(games), [games]);
  const byCode = useMemo(() => new Map(games.map((g) => [g.code, g])), [games]);
  const live: Live = { chances, byCode };
  const name = (t: number) => teams[t]?.name ?? '?';
  const projected = world.status === 'projected';
  const firstRound = weeksShort(games.find((g) => g.round === 1)?.weeks ?? []);
  const liveGames = games.filter(isLive);
  const roads = useMemo(() => new Map(trees.map((t) => [t.root.code, traced !== null ? roadOf(t, games, traced) : new Set<string>()])), [trees, games, traced]);
  const tracedRoad = traced !== null ? trees.flatMap((t) => [...(roads.get(t.root.code) ?? [])]).map((c) => byCode.get(c)!).filter(Boolean).sort((x, y) => x.round - y.round) : [];
  const titleCodes = new Set(trees[0] ? [...collect(trees[0], byCode)] : []);
  const alsoLive = liveGames.filter((g) => !titleCodes.has(g.code));
  const oddsRows = Object.entries(titleOdds)
    .map(([t, p]) => ({ team: Number(t), pct: p }))
    .filter((r) => r.pct >= 0.5)
    .sort((x, y) => y.pct - x.pct)
    .slice(0, 4);
  const trace = (t: number) => setTraced((cur) => (cur === t ? null : t));

  return (
    <View style={styles.wrap}>
      <View style={styles.header}>
        {liveGames.length > 0 && !whatIf && (
          <View style={styles.livePill}>
            <Pulse style={styles.liveDot} />
            <Text style={styles.liveText}>LIVE{liveWeek ? ` · WEEK ${liveWeek}` : ''}</Text>
          </View>
        )}
        <View style={styles.headerRow}>
          <Text style={styles.title}>
            <Text style={styles.titleGreen}>{projected ? 'Bracket' : 'The bracket'}</Text>
            {projected && week ? ` after Wk ${week}` : ''}
          </Text>
          {!whatIf && <ShareButton shareRef={{ kind: 'bracket', season }} title={`${season} bracket`} />}
        </View>
        <View style={styles.badgeRow}>
          <View style={[styles.badge, { backgroundColor: whatIf ? GREEN : projected ? '#ffb000' : CREAM }]}>
            <Text style={styles.badgeText}>{whatIf ? 'WHAT-IF' : projected ? 'PROJECTED' : 'LIVE BRACKET'}</Text>
          </View>
          <Text style={styles.badgeNote}>{whatIf ? 'Your what-if world. Picked games fill in.' : 'Tap a team to trace their road.'}</Text>
        </View>
      </View>

      {trees.map((tree, i) => {
        const tone = TONES[tree.tone];
        const layout = oneSided(tree, games, PHONE);
        const board = <Board layout={layout} tree={tree} teams={teams} records={records} me={me} traced={traced} road={roads.get(tree.root.code) ?? new Set()} live={live} titleOdds={titleOdds} onTrace={trace} />;
        return (
          <View key={tree.root.code} style={styles.section}>
            <View style={styles.sectionHead}>
              <Text style={[styles.sectionTitle, { color: tone.color }]}>{tree.title}</Text>
              <Text style={styles.sectionSub}>{tree.take === 'loser' ? 'Losers advance' : `${i === 0 ? `${firstRound} → ` : ''}${weeksShort(tree.root.weeks)}`}</Text>
            </View>
            {layout.w > room ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {board}
              </ScrollView>
            ) : (
              board
            )}
            {tree.take === 'loser' && <Text style={styles.note}>Lose to move on. The Toilet Bowl’s loser finishes last.</Text>}

            {i === 0 && traced !== null && (
              <View style={styles.tracePanel}>
                <View style={styles.rowBetween}>
                  <Text style={styles.traceTitle}>{name(traced).toUpperCase()}&apos;S ROAD</Text>
                  <Pressable onPress={() => setTraced(null)} accessibilityRole="button" accessibilityLabel="Stop tracing" style={styles.close}>
                    <Text style={styles.closeText}>×</Text>
                  </Pressable>
                </View>
                {tracedRoad.map((g) => {
                  const opp = g.a === traced ? g.b : g.b === traced ? g.a : null;
                  const score = isLive(g) ? ` · ${(g.a === traced ? g.score_a : g.score_b)?.toFixed(1)} – ${(g.a === traced ? g.score_b : g.score_a)?.toFixed(1)}` : g.settled ? (g.winner === traced ? ' · Won' : ' · Lost') : '';
                  return (
                    <View key={g.code} style={styles.traceRow}>
                      <View style={[styles.traceDot, { backgroundColor: g.settled ? (g.winner === traced ? GREEN : '#ff7a1a') : isLive(g) ? '#ff3b30' : '#ffb000' }]} />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.traceWhen}>
                          {g.label.toUpperCase()} · {weeksShort(g.weeks).toUpperCase()}
                        </Text>
                        <Text style={styles.traceWhat}>
                          {opp !== null ? `vs ${name(opp)}` : 'Opponent to be decided'}
                          {score}
                        </Text>
                      </View>
                    </View>
                  );
                })}
                {titleOdds[traced] !== undefined && <Text style={styles.note}>{Math.round(titleOdds[traced])}% to win it all.</Text>}
                <Pressable onPress={() => onTeam(traced)} accessibilityRole="button" style={styles.pathButton}>
                  <Text style={styles.pathButtonText}>See {name(traced)}&apos;s path →</Text>
                </Pressable>
              </View>
            )}

            {i === 0 && oddsRows.length > 0 && !whatIf && (
              <View style={styles.panel}>
                <View style={styles.rowBetween}>
                  <Text style={styles.panelTitle}>TITLE ODDS</Text>
                  <Text style={styles.sectionSub}>Simulated playoffs</Text>
                </View>
                {oddsRows.map((r) => (
                  <View key={r.team} style={styles.oddsRow}>
                    <Text style={styles.oddsName} numberOfLines={1}>
                      {name(r.team)}
                    </Text>
                    <View style={styles.oddsTrack}>
                      <View style={{ width: `${(100 * r.pct) / oddsRows[0].pct}%`, backgroundColor: GREEN }} />
                    </View>
                    <Text style={styles.oddsPct}>{Math.round(r.pct)}%</Text>
                  </View>
                ))}
              </View>
            )}

            {i === 0 && alsoLive.length > 0 && (
              <View style={{ gap: 8 }}>
                <Text style={styles.sectionTitle}>Also live</Text>
                {alsoLive.map((g) => {
                  const aLeads = (g.score_a ?? 0) >= (g.score_b ?? 0);
                  return (
                    <View key={g.code} style={[styles.alsoRow, { borderColor: g.toilet_bowl ? 'rgba(255,122,26,0.35)' : 'rgba(255,255,255,0.1)' }]}>
                      <Text style={[styles.alsoLabel, { color: g.toilet_bowl ? '#ff7a1a' : CREAM }]} numberOfLines={1}>
                        {g.label.toUpperCase()}
                      </Text>
                      <Text style={styles.alsoScore}>
                        <Text style={{ fontWeight: '800' }}>{g.a !== null ? name(g.a) : '?'}</Text> <Text style={{ color: aLeads ? GREEN : 'rgba(245,244,236,0.55)' }}>{(g.score_a ?? 0).toFixed(1)}</Text> –{' '}
                        <Text style={{ color: !aLeads ? GREEN : 'rgba(245,244,236,0.55)' }}>{(g.score_b ?? 0).toFixed(1)}</Text> <Text style={{ fontWeight: '800' }}>{g.b !== null ? name(g.b) : '?'}</Text>
                      </Text>
                    </View>
                  );
                })}
              </View>
            )}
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
              {isLive(g) && (
                <Text style={styles.placementLive}>
                  {(g.score_a ?? 0).toFixed(1)} – {(g.score_b ?? 0).toFixed(1)} <Text style={{ color: '#ff8a80' }}>LIVE</Text>
                </Text>
              )}
              {g.settled && g.winner !== null && <Text style={styles.won}>{name(g.winner)} won</Text>}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

/** Every game in a bracket tree. */
function collect(tree: Tree, byCode: Map<string, BoardGame>): string[] {
  const out: string[] = [];
  const walk = (g: BoardGame) => {
    out.push(g.code);
    for (const s of g.sources) if (s.kind !== 'seed') walk(byCode.get(s.code)!);
  };
  walk(tree.root);
  return out;
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16, gap: 26 },
  header: { gap: 8 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  livePill: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, borderWidth: 1, borderColor: 'rgba(255,59,48,0.5)', backgroundColor: 'rgba(255,59,48,0.14)' },
  liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#ff3b30' },
  liveText: { fontFamily: Fonts.display, fontSize: 13, letterSpacing: 1, color: '#ff8a80' },
  title: { flex: 1, fontFamily: Fonts.display, fontSize: 32, lineHeight: 36, color: CREAM, textTransform: 'uppercase' },
  titleGreen: { color: GREEN },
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
  cardTop: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  seed: { minWidth: 18, fontFamily: Fonts.display, fontSize: 22, color: CREAM },
  record: { marginLeft: 'auto', fontFamily: Fonts.display, fontSize: 14, color: 'rgba(245,244,236,0.85)' },
  score: { marginLeft: 'auto', fontFamily: Fonts.display, fontSize: 19 },
  band: { height: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 8, backgroundColor: CREAM },
  bandText: { flex: 1, fontFamily: Fonts.display, fontSize: 12, letterSpacing: 0.5, color: INK, textTransform: 'uppercase' },
  bandChance: { fontFamily: Fonts.display, fontSize: 11 },
  chanceTrack: { height: 3, flexDirection: 'row', backgroundColor: 'rgba(245,244,236,0.12)' },
  tile: { alignItems: 'center', justifyContent: 'center' },
  tileText: { fontFamily: Fonts.display, color: '#ffffff' },
  slot: { position: 'absolute', borderRadius: 8, overflow: 'hidden', borderWidth: 1, borderStyle: 'dashed', borderColor: 'rgba(245,244,236,0.3)', backgroundColor: '#10151c' },
  slotLead: { borderColor: 'rgba(57,255,20,0.6)', backgroundColor: 'rgba(57,255,20,0.05)', alignItems: 'center', justifyContent: 'center' },
  slotLeadKicker: { fontSize: 9.5, fontWeight: '800', color: 'rgba(245,244,236,0.66)' },
  slotLeadName: { fontFamily: Fonts.display, fontSize: 14, color: '#9dff86', textTransform: 'uppercase' },
  slotText: { flex: 1, textAlign: 'center', textAlignVertical: 'center', paddingTop: 10, paddingHorizontal: 4, fontSize: 10, fontWeight: '700', color: 'rgba(245,244,236,0.66)' },
  slotBand: { height: 14, backgroundColor: 'rgba(245,244,236,0.12)' },
  end: { position: 'absolute', borderRadius: 10, borderWidth: 2, overflow: 'hidden', backgroundColor: '#10151c', shadowOpacity: 0.6, shadowRadius: 14, shadowOffset: { width: 0, height: 0 } },
  endBody: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3, paddingHorizontal: 4 },
  endName: { fontFamily: Fonts.display, fontSize: 13, color: CREAM, textTransform: 'uppercase' },
  endOdds: { fontFamily: Fonts.display, fontSize: 24, lineHeight: 26, color: GREEN },
  endOddsLabel: { fontSize: 9, fontWeight: '800', color: 'rgba(245,244,236,0.75)' },
  endBand: { paddingVertical: 4, paddingHorizontal: 2, alignItems: 'center' },
  endLabel: { fontFamily: Fonts.display, fontSize: 13, letterSpacing: 0.5, color: INK, textTransform: 'uppercase' },
  tracePanel: { gap: 10, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: 'rgba(57,255,20,0.35)', backgroundColor: '#121821' },
  traceTitle: { fontFamily: Fonts.display, fontSize: 18, letterSpacing: 0.6, color: CREAM },
  close: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: 'rgba(255,255,255,0.15)', alignItems: 'center', justifyContent: 'center' },
  closeText: { fontSize: 18, color: CREAM },
  traceRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  traceDot: { width: 12, height: 12, borderRadius: 6, marginTop: 3 },
  traceWhen: { fontFamily: Fonts.display, fontSize: 12, letterSpacing: 0.8, color: '#9dff86' },
  traceWhat: { fontSize: 14, fontWeight: '800', color: CREAM },
  pathButton: { minHeight: 46, borderRadius: 23, backgroundColor: GREEN, alignItems: 'center', justifyContent: 'center' },
  pathButtonText: { fontSize: 14, fontWeight: '800', color: INK },
  panel: { gap: 8, padding: 14, borderRadius: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', backgroundColor: '#121821' },
  panelTitle: { fontFamily: Fonts.display, fontSize: 16, letterSpacing: 0.8, color: CREAM },
  oddsRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  oddsName: { width: 70, fontSize: 13.5, fontWeight: '800', color: CREAM },
  oddsTrack: { flex: 1, height: 8, borderRadius: 4, overflow: 'hidden', flexDirection: 'row', backgroundColor: 'rgba(245,244,236,0.1)' },
  oddsPct: { width: 40, textAlign: 'right', fontFamily: Fonts.display, fontSize: 15, color: CREAM },
  alsoRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, backgroundColor: '#141a22' },
  alsoLabel: { width: 84, fontFamily: Fonts.display, fontSize: 11, letterSpacing: 0.6 },
  alsoScore: { flex: 1, fontFamily: Fonts.display, fontSize: 14, color: CREAM },
  placement: { gap: 6, borderRadius: 10, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', backgroundColor: '#141a22', paddingHorizontal: 12, paddingVertical: 10 },
  placementHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  placementTitle: { fontFamily: Fonts.display, fontSize: 15, letterSpacing: 0.5, color: GREEN, textTransform: 'uppercase' },
  placementWeeks: { fontSize: 11, color: 'rgba(245,244,236,0.65)' },
  placementRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  placementSide: { flex: 1, fontSize: 12.5, lineHeight: 17, color: 'rgba(245,244,236,0.9)' },
  placementRight: { textAlign: 'right' },
  placementLive: { fontFamily: Fonts.display, fontSize: 14, color: CREAM },
  vs: { fontFamily: Fonts.display, fontSize: 13, color: 'rgba(245,244,236,0.62)' },
  won: { fontSize: 12, fontWeight: '700', color: GREEN },
});
