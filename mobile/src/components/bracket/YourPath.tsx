import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { ShareSheet } from '@/components/ShareSheet';
import { Text } from '@/components/Text';
import { Fonts } from '@/constants/theme';
import { haptics } from '@/lib/haptics';
import { ordinal, type PlayoffWorld, type World, type WorldTeam } from '@/lib/bracketEngine';
import {
  firstOpponent,
  GOAL_CHIP,
  goalClinch,
  goalsOf,
  goalVerdict,
  goalWord,
  pathKind,
  pathRows,
  resultState,
  rootWhy,
  seedText,
  weekPoints,
  weeksText,
  type Goal,
  type PathSide,
  type RaceRow,
  type TeamPath,
} from '@/lib/pathGuide';
import { usePlayoffOdds, usePlayoffPaths } from '@/lib/queries';

// Your Path (2026-12-01, the user's combined pick from the "Your Path +
// Living Bracket" canvas; the web's frontend/src/components/bracket/
// YourPath.tsx is its twin): the chance to get in, the fork at this
// week's game, every way in as swipeable scenario cards (lib/pathGuide.ts,
// backend playoff_paths.py), the points race, what to root for (only what
// the paths need), and the road if they get in. Replaces the Tower.

const GREEN = '#39ff14';
const ORANGE = '#ff7a1a';
const CREAM = '#f5f4ec';
const INK = '#0b0f14';
const CARD_W = 300;

function pct(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  if (n >= 99.95) return 'IN';
  if (n > 0 && n < 1) return '<1%';
  return `${Math.round(n)}%`;
}

function Ring({ value }: { value: number }) {
  const size = 112;
  const r = 50;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, value)) / 100;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke="rgba(245,244,236,0.1)" strokeWidth={10} fill="none" />
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={GREEN}
          strokeWidth={10}
          fill="none"
          strokeDasharray={`${c * p} ${c}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </Svg>
      <Text style={styles.ringValue}>{pct(value)}</Text>
      <Text style={styles.ringLabel}>TO GET IN</Text>
    </View>
  );
}

function PathCard({ path, n, name, teamName, goal, world, week, onShare }: { path: TeamPath; n: number; name: (t: number) => string; teamName: string; goal: Goal | undefined; world: PlayoffWorld; week: number; onShare?: () => void }) {
  const rows = pathRows(path, name);
  const states = rows.map((r) => (r.result ? resultState(r.result, world, week) : null));
  const missed = states.some((s) => s?.state === 'miss');
  const done = states.filter((s) => s?.state === 'hit').length;
  const needed = rows.filter((r) => r.result).length;
  return (
    <View style={[styles.pathCard, missed && styles.pathCardMissed]}>
      <View style={styles.rowBetween}>
        <View style={styles.pathTitleBox}>
          <Text style={styles.pathTitle}>PATH {n}</Text>
        </View>
        <View style={styles.row}>
          {needed > 0 && (
            <View style={[styles.tag, { backgroundColor: missed ? 'rgba(255,122,26,0.16)' : 'rgba(57,255,20,0.14)' }]}>
              <Text style={[styles.tagText, { color: missed ? '#ff9a4a' : '#9dff86' }]}>{missed ? 'OFF THE TABLE' : `${done} OF ${needed} DONE`}</Text>
            </View>
          )}
          {onShare && (
            <Pressable onPress={onShare} accessibilityRole="button" accessibilityLabel={`Share path ${n}`} style={styles.shareRound}>
              <Text style={styles.shareRoundText}>↗</Text>
            </Pressable>
          )}
        </View>
      </View>
      <Text style={styles.pathKind}>{pathKind(path)}</Text>
      {rows.map((r, i) => {
        const s = states[i];
        const tab = s?.state === 'hit' ? GREEN : s?.state === 'miss' ? ORANGE : r.result ? 'rgba(11,15,20,0.22)' : GREEN;
        const tag = !s ? '' : s.state === 'hit' ? '✓' : s.state === 'miss' ? '✗' : s.state === 'live' ? (s.lead ? 'LEADS' : 'TRAILS') : '';
        return (
          <View key={i} style={[styles.bar, s?.state === 'miss' && styles.barMissed]}>
            <View style={[styles.barTab, { backgroundColor: tab }]}>
              <Text style={styles.barTabText}>{i + 1}</Text>
            </View>
            <Text style={styles.barText}>{r.text}</Text>
            {tag ? <Text style={[styles.barState, { color: s?.state === 'hit' ? '#1f7a0a' : '#b4530b' }]}>{tag}</Text> : null}
          </View>
        );
      })}
      <View style={{ flex: 1 }} />
      <View style={styles.verdict}>
        <Text style={styles.verdictTitle}>{goalVerdict(goal, teamName).toUpperCase()}</Text>
        <Text style={styles.verdictSeed}>{seedText(path.seed, world.games)}</Text>
      </View>
    </View>
  );
}

function Race({ race, name, world, week, me }: { race: RaceRow[]; name: (t: number) => string; world: PlayoffWorld; week: number; me: number }) {
  const rows = race.map((r) => ({ ...r, live: r.points_for + weekPoints(world, week, r.team_id) }));
  const top = Math.max(...rows.map((r) => r.live));
  const low = Math.min(...rows.map((r) => r.live));
  const mine = rows.find((r) => r.team_id === me)?.live ?? 0;
  const live = rows.some((r) => weekPoints(world, week, r.team_id) > 0);
  const notes = rows.filter((r) => r.joins !== 'either' && r.team_id !== me).map((r) => `${name(r.team_id)} joins only with a ${r.joins}`);
  return (
    <View style={styles.panel}>
      <View style={styles.rowBetween}>
        <Text style={styles.panelTitle}>THE POINTS RACE</Text>
        <Text style={styles.small}>{live ? 'Live, with this week' : 'Decides the points paths'}</Text>
      </View>
      {rows.map((r) => {
        const gap = mine - r.live;
        return (
          <View key={r.team_id} style={styles.raceRow}>
            <Text style={[styles.raceName, r.team_id === me && { color: GREEN }]} numberOfLines={1}>
              {name(r.team_id)}
            </Text>
            <View style={styles.raceTrack}>
              <View style={{ width: `${top === low ? 100 : 12 + (88 * (r.live - low)) / (top - low)}%`, backgroundColor: r.team_id === me ? GREEN : 'rgba(245,244,236,0.4)' }} />
            </View>
            <Text style={styles.racePf}>{r.live.toFixed(1)}</Text>
            <Text style={[styles.raceGap, { color: gap >= 0 ? '#9dff86' : '#ff9a4a' }]}>{r.team_id === me ? '' : `${gap >= 0 ? '+' : '−'}${Math.abs(gap).toFixed(1)}`}</Text>
          </View>
        );
      })}
      <Text style={styles.small}>Season points for.{notes.length ? ` ${notes.join(' · ')}` : ''}</Text>
    </View>
  );
}

export function YourPath({
  season,
  world,
  today,
  teams,
  team,
  onTeam,
}: {
  season: number;
  world: PlayoffWorld;
  today: World;
  teams: Record<number, WorldTeam>;
  team: number;
  onTeam: (team: number) => void;
}) {
  const pathsQ = usePlayoffPaths(season, team);
  const oddsQ = usePlayoffOdds(season, team);
  const [share, setShare] = useState<number | 'all' | null>(null);
  // Which race the cards show (2026-12-07): a playoff spot, the bye, the
  // 1 seed. Per team; a team already in starts on the next race.
  const [picked, setPicked] = useState<{ team: number; goal: Goal } | null>(null);
  const name = (t: number) => teams[t]?.name ?? '?';
  const me = teams[team];
  const body = pathsQ.data;
  const o = oddsQ.data;
  const mine = o?.teams.find((t) => t.team_id === team);
  const seedToday = today.standings.find((r) => r.team_id === team)?.seed ?? null;
  const goals = goalsOf(body?.paths ?? null);
  const goal: Goal = (picked?.team === team && goals.some((g) => g.goal === picked.goal) ? picked.goal : goals[0]?.goal) ?? 'playoffs';
  const p = goals.find((g) => g.goal === goal) ?? body?.paths ?? null;
  const oddsOk = goal === 'playoffs';
  const status = body?.lines?.status ?? null;
  const win: PathSide | undefined = p?.win ?? p?.any;
  const loss: PathSide | undefined = p?.loss;
  const lockCount = win?.paths.length ?? 0;
  const chips = useMemo(
    () => [...world.teams].sort((a, b) => (today.standings.find((r) => r.team_id === a.team_id)?.seed ?? 99) - (today.standings.find((r) => r.team_id === b.team_id)?.seed ?? 99)),
    [world.teams, today],
  );
  const seedName = (s: number) => {
    const t = today.standings.find((r) => r.seed === s)?.team_id;
    return t ? name(t) : `the ${s} seed`;
  };
  const firstSeed = win?.paths.find((x) => x.seed)?.seed ?? win?.seed ?? null;
  const road = (() => {
    if (!firstSeed) return [];
    const opp = firstSeed[0] === firstSeed[1] ? firstOpponent(firstSeed[0], world.games) : null;
    const opener = world.games.find((g) => g.bracket === 'winners' && g.round === (opp === 'bye' ? 2 : 1));
    const final = world.games.find((g) => g.bracket === 'winners' && g.places?.[0] === 1);
    return [
      {
        when: weeksText(opener?.weeks ?? []),
        what: opp === 'bye' ? 'A bye, then the semis' : opp ? `At the ${opp.seed} seed` : `As the ${firstSeed[0]} or ${firstSeed[1]} seed`,
        note: opp && opp !== 'bye' ? `${seedName(opp.seed)} today` : '',
        color: CREAM,
      },
      { when: weeksText(final?.weeks ?? []), what: 'The final', note: 'For the title', color: CREAM },
      { when: 'TITLE', what: pct(mine?.title_pct), note: 'Champion odds', color: GREEN },
    ];
  })();
  const sides = [
    { side: win, label: p?.opponent_id ? `If ${me?.name} wins` : 'This week' },
    { side: loss, label: `If ${me?.name} loses` },
  ].filter((x) => x.side && x.side.paths.length > 0);

  return (
    <View style={styles.wrap}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {chips.map((t) => {
          const on = t.team_id === team;
          return (
            <Pressable
              key={t.team_id}
              onPress={() => {
                haptics.tap();
                onTeam(t.team_id);
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              style={[styles.chip, on && styles.chipOn]}>
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{t.name}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {pathsQ.isPending ? (
        <ActivityIndicator color={GREEN} style={{ marginTop: 40 }} />
      ) : (
        <>
          <View style={styles.hero}>
            <Ring value={mine?.playoff_pct ?? (status === 'clinched' ? 100 : 0)} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.heroName}>{me?.name}</Text>
              <Text style={styles.heroSub}>
                {me?.team_name} · {p?.record ?? ''}
              </Text>
              <View style={styles.tags}>
                {seedToday !== null && (
                  <View style={styles.tagPlain}>
                    <Text style={styles.tagText}>{ordinal(seedToday).toUpperCase()} TODAY</Text>
                  </View>
                )}
                {lockCount > 0 && (
                  <View style={[styles.tagPlain, { backgroundColor: 'rgba(57,255,20,0.14)' }]}>
                    <Text style={[styles.tagText, { color: '#9dff86' }]}>
                      {lockCount} {lockCount === 1 ? 'WAY' : 'WAYS'} TO LOCK IT
                    </Text>
                  </View>
                )}
              </View>
            </View>
          </View>

          {body?.lines && (status !== 'alive' || !p) && (
            <View style={styles.panel}>
              {body.lines.lines.map((l) => (
                <View key={l} style={styles.lineRow}>
                  <View style={[styles.dot, { backgroundColor: l.startsWith('Eliminated') ? ORANGE : GREEN }]} />
                  <Text style={styles.lineText}>{l}</Text>
                </View>
              ))}
            </View>
          )}

          {p && p.opponent_id !== null && win && loss && (
            <View>
              <View style={styles.stem} />
              <View style={styles.forkNode}>
                <Text style={styles.forkKicker}>WEEK {p.week} · THE FORK</Text>
                <Text style={styles.forkTitle}>vs {name(p.opponent_id)}</Text>
              </View>
              <View style={styles.split}>
                <View style={styles.splitStem} />
                <View style={styles.splitBar} />
                <View style={[styles.splitLeg, { left: '25%', backgroundColor: GREEN }]} />
                <View style={[styles.splitLeg, { right: '25%', backgroundColor: ORANGE }]} />
              </View>
              <View style={styles.forkRow}>
                <View style={[styles.forkCard, { borderColor: GREEN, backgroundColor: 'rgba(57,255,20,0.1)' }]}>
                  <Text style={[styles.forkLabel, { color: GREEN }]}>WIN</Text>
                  <Text style={styles.forkBig}>{win.verdict === 'in' ? goalWord(goal) : win.verdict === 'out' ? 'OUT' : oddsOk ? `${pct(o?.focus?.next_game?.if_win_pct)} IN` : 'IN PLAY'}</Text>
                  <Text style={styles.forkNote}>
                    {win.verdict === 'in' ? goalClinch(goal) : win.verdict === 'out' ? 'Still out' : `${win.paths.length} ${win.paths.length === 1 ? 'way' : 'ways'} to lock it`}
                  </Text>
                </View>
                <View style={[styles.forkCard, { borderColor: ORANGE, backgroundColor: 'rgba(255,122,26,0.08)' }]}>
                  <Text style={[styles.forkLabel, { color: ORANGE }]}>LOSE</Text>
                  <Text style={styles.forkBig}>{loss.verdict === 'in' ? goalWord(goal) : loss.verdict === 'out' ? 'OUT' : oddsOk ? `${pct(o?.focus?.next_game?.if_loss_pct)} IN` : 'IN PLAY'}</Text>
                  <Text style={styles.forkNote}>
                    {loss.verdict === 'out' ? (oddsOk ? `Proven.${mine && mine.toilet_bowl_pct > 0 ? ` ${pct(mine.toilet_bowl_pct)} Toilet Bowl.` : ''}` : 'Proven.') : loss.verdict === 'in' ? (oddsOk ? 'In either way' : `${goalClinch(goal)} either way`) : `${loss.paths.length} ${loss.paths.length === 1 ? 'way' : 'ways'} still in`}
                  </Text>
                </View>
              </View>
            </View>
          )}

          {goals.length > 1 && (
            <View style={styles.goalRow} accessibilityRole="tablist">
              <Text style={styles.goalKicker}>THE RACE</Text>
              {goals.map((g) => {
                const on = g.goal === goal;
                return (
                  <Pressable
                    key={g.goal}
                    onPress={() => {
                      haptics.tap();
                      setPicked({ team, goal: g.goal ?? 'playoffs' });
                    }}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: on }}
                    style={[styles.goalChip, on && styles.goalChipOn]}>
                    <Text style={[styles.goalChipText, on && styles.goalChipTextOn]}>{GOAL_CHIP[g.goal ?? 'playoffs'].toUpperCase()}</Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          {sides.map(({ side, label }) => (
            <View key={label} style={{ gap: 10 }}>
              <Text style={styles.h2}>
                {label}: <Text style={{ color: GREEN }}>the locks</Text>
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} snapToInterval={CARD_W + 12} decelerationRate="fast" contentContainerStyle={{ gap: 12, paddingRight: 16 }}>
                {side!.paths.map((path, i) => (
                  <PathCard key={i} path={path} n={i + 1} name={name} teamName={me?.name ?? ''} goal={goal} world={world} week={p!.week} onShare={side === win ? () => setShare(i + 1) : undefined} />
                ))}
              </ScrollView>
              {side!.more_ways && <Text style={styles.small}>A few rarer combinations get in too.</Text>}
            </View>
          ))}

          {p && p.race.length > 0 && <Race race={p.race} name={name} world={world} week={p.week} me={team} />}

          {p && p.root_for.length > 0 && (
            <View style={{ gap: 10 }}>
              <View style={styles.rowBetween}>
                <Text style={styles.h2}>Root for</Text>
                <Text style={styles.small}>Only what the locks need</Text>
              </View>
              {p.root_for.map((r) => {
                const s = resultState(r, world, p.week);
                return (
                  <View key={`${r.winner}-${r.loser}`} style={styles.root}>
                    <View style={styles.rowBetween}>
                      <Text style={styles.rootTitle}>
                        {name(r.winner).toUpperCase()} <Text style={styles.rootOver}>over</Text> {name(r.loser).toUpperCase()}
                      </Text>
                      <View style={[styles.tag, { backgroundColor: 'rgba(57,255,20,0.16)' }]}>
                        <Text style={[styles.tagText, { color: '#9dff86' }]}>
                          {s.state === 'hit' ? '✓ DONE' : s.state === 'miss' ? '✗ MISSED' : s.state === 'live' ? (s.lead ? 'LIVE · LEADS' : 'LIVE · TRAILS') : `PATH ${r.paths.join(' + ')}`}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.rootWhy}>{rootWhy(r, p.race, name)}</Text>
                  </View>
                );
              })}
            </View>
          )}

          {road.length > 0 && (
            <View style={{ gap: 10 }}>
              <Text style={styles.h2}>If {me?.name} gets in</Text>
              <View style={{ flexDirection: 'row' }}>
                {road.map((s, i) => (
                  <View key={i} style={[styles.roadStep, { borderTopColor: s.color }]}>
                    <Text style={[styles.roadWhen, { color: s.color }]}>{s.when}</Text>
                    <Text style={styles.roadWhat}>{s.what}</Text>
                    {s.note ? <Text style={styles.small}>{s.note}</Text> : null}
                  </View>
                ))}
              </View>
            </View>
          )}

          {p && lockCount > 0 && (
            <Pressable onPress={() => setShare('all')} accessibilityRole="button" style={styles.shareBig}>
              <Text style={styles.shareBigText}>Share {me?.name}&apos;s scenarios ↗</Text>
            </Pressable>
          )}
          {!p && !body?.lines && <Text style={styles.small}>Nothing left to decide in the regular season.</Text>}
        </>
      )}

      {share !== null && (
        <ShareSheet
          shareRef={{ kind: 'path', season, team_id: team, ...(goal === 'playoffs' ? {} : { goal }), ...(share === 'all' ? {} : { path: share }) }}
          title={`${me?.name}'s ${goal === 'top_seed' ? '1 seed' : goal === 'bye' ? 'bye' : 'playoff'} scenarios`}
          paths={share === 'all' ? lockCount : 0}
          onClose={() => setShare(null)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16, gap: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  chips: { gap: 8 },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 22, borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)' },
  chipOn: { backgroundColor: CREAM, borderColor: CREAM },
  chipText: { fontFamily: Fonts.bodyBold, fontSize: 13, color: CREAM },
  chipTextOn: { color: INK },
  goalRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  goalKicker: { fontFamily: Fonts.display, fontSize: 12, letterSpacing: 2, color: 'rgba(245,244,236,0.6)', marginRight: 2 },
  goalChip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 22, borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)' },
  goalChipOn: { backgroundColor: GREEN, borderColor: GREEN },
  goalChipText: { fontFamily: Fonts.display, fontSize: 15, letterSpacing: 0.5, color: CREAM },
  goalChipTextOn: { color: INK },
  hero: { flexDirection: 'row', alignItems: 'center', gap: 16, padding: 16, borderRadius: 18, backgroundColor: '#121821', borderWidth: 1, borderColor: 'rgba(57,255,20,0.3)' },
  ringValue: { fontFamily: Fonts.display, fontSize: 32, lineHeight: 34, color: GREEN },
  ringLabel: { fontSize: 10, fontWeight: '700', letterSpacing: 0.6, color: 'rgba(245,244,236,0.72)' },
  heroName: { fontFamily: Fonts.display, fontSize: 28, lineHeight: 30, color: CREAM, textTransform: 'uppercase' },
  heroSub: { fontSize: 13, color: 'rgba(245,244,236,0.75)' },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  tag: { borderRadius: 4, paddingHorizontal: 6, paddingVertical: 3 },
  tagPlain: { borderRadius: 4, paddingHorizontal: 7, paddingVertical: 3, backgroundColor: 'rgba(245,244,236,0.1)' },
  tagText: { fontFamily: Fonts.display, fontSize: 11.5, letterSpacing: 0.6, color: CREAM },
  panel: { gap: 8, padding: 14, borderRadius: 16, backgroundColor: '#0f141b', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  panelTitle: { fontFamily: Fonts.display, fontSize: 17, letterSpacing: 0.8, color: CREAM },
  small: { fontSize: 12, lineHeight: 16, color: 'rgba(245,244,236,0.66)' },
  lineRow: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 6 },
  lineText: { flex: 1, fontSize: 14, lineHeight: 20, color: CREAM },
  stem: { alignSelf: 'center', width: 3, height: 26, backgroundColor: 'rgba(245,244,236,0.5)' },
  forkNode: { alignSelf: 'center', alignItems: 'center', paddingHorizontal: 24, paddingVertical: 12, borderRadius: 14, borderWidth: 2, borderColor: CREAM, backgroundColor: '#121821' },
  forkKicker: { fontFamily: Fonts.display, fontSize: 13, letterSpacing: 1, color: 'rgba(245,244,236,0.7)' },
  forkTitle: { fontFamily: Fonts.display, fontSize: 24, color: CREAM, textTransform: 'uppercase' },
  split: { height: 40 },
  splitStem: { position: 'absolute', left: '50%', top: 0, width: 3, height: 16, marginLeft: -1.5, backgroundColor: 'rgba(245,244,236,0.5)' },
  splitBar: { position: 'absolute', left: '25%', right: '25%', top: 16, height: 3, backgroundColor: 'rgba(245,244,236,0.5)' },
  splitLeg: { position: 'absolute', top: 16, width: 3, height: 24 },
  forkRow: { flexDirection: 'row', gap: 10 },
  forkCard: { flex: 1, padding: 12, borderRadius: 14, borderWidth: 2 },
  forkLabel: { fontFamily: Fonts.display, fontSize: 14, letterSpacing: 1 },
  forkBig: { fontFamily: Fonts.display, fontSize: 32, lineHeight: 36, color: CREAM },
  forkNote: { fontSize: 12, color: 'rgba(245,244,236,0.8)' },
  h2: { fontFamily: Fonts.display, fontSize: 21, letterSpacing: 0.8, color: CREAM, textTransform: 'uppercase' },
  pathCard: { width: CARD_W, gap: 9, padding: 14, borderRadius: 16, backgroundColor: '#121821', borderWidth: 1.5, borderColor: 'rgba(57,255,20,0.5)' },
  pathCardMissed: { opacity: 0.55, borderColor: 'rgba(245,244,236,0.15)' },
  pathTitleBox: { borderWidth: 2, borderColor: GREEN, borderRadius: 8, paddingHorizontal: 10 },
  pathTitle: { fontFamily: Fonts.display, fontSize: 24, lineHeight: 30, color: GREEN },
  shareRound: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center' },
  shareRoundText: { fontSize: 16, color: CREAM },
  pathKind: { fontSize: 12.5, color: 'rgba(245,244,236,0.75)' },
  bar: { flexDirection: 'row', alignItems: 'stretch', minHeight: 44, borderRadius: 6, overflow: 'hidden', backgroundColor: CREAM },
  barMissed: { backgroundColor: 'rgba(245,244,236,0.3)' },
  barTab: { width: 36, alignItems: 'center', justifyContent: 'center' },
  barTabText: { fontFamily: Fonts.display, fontSize: 20, color: INK },
  barText: { flex: 1, alignSelf: 'center', paddingHorizontal: 10, paddingVertical: 6, fontFamily: Fonts.display, fontSize: 16, lineHeight: 19, color: INK },
  barState: { alignSelf: 'center', paddingRight: 10, fontFamily: Fonts.display, fontSize: 11, letterSpacing: 0.6 },
  verdict: { borderRadius: 10, padding: 10, backgroundColor: GREEN, alignItems: 'center' },
  verdictTitle: { fontFamily: Fonts.display, fontSize: 26, lineHeight: 28, color: INK },
  verdictSeed: { fontFamily: Fonts.display, fontSize: 13, letterSpacing: 0.8, color: INK },
  raceRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  raceName: { width: 64, fontSize: 13, fontWeight: '800', color: CREAM },
  raceTrack: { flex: 1, height: 8, borderRadius: 4, overflow: 'hidden', flexDirection: 'row', backgroundColor: 'rgba(245,244,236,0.08)' },
  racePf: { width: 58, textAlign: 'right', fontFamily: Fonts.display, fontSize: 14, color: CREAM },
  raceGap: { width: 54, textAlign: 'right', fontFamily: Fonts.display, fontSize: 14 },
  root: { gap: 6, padding: 12, borderRadius: 12, backgroundColor: '#141a22', borderWidth: 1, borderColor: 'rgba(57,255,20,0.25)' },
  rootTitle: { flex: 1, fontFamily: Fonts.display, fontSize: 18, color: CREAM },
  rootOver: { fontSize: 14, color: 'rgba(245,244,236,0.55)' },
  rootWhy: { fontSize: 12.5, lineHeight: 17, color: 'rgba(245,244,236,0.8)' },
  roadStep: { flex: 1, gap: 4, paddingHorizontal: 8, paddingVertical: 10, borderTopWidth: 3, backgroundColor: '#121821' },
  roadWhen: { fontFamily: Fonts.display, fontSize: 12, letterSpacing: 0.8 },
  roadWhat: { fontSize: 13, fontWeight: '800', color: CREAM },
  shareBig: { minHeight: 50, borderRadius: 25, backgroundColor: GREEN, alignItems: 'center', justifyContent: 'center' },
  shareBigText: { fontSize: 15, fontWeight: '800', color: INK },
});
