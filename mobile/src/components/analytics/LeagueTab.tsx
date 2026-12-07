import { Pressable, StyleSheet, View } from 'react-native';

import { ANTON, Elite } from '@/components/elite/Elite';
import { Text } from '@/components/Text';
import { Fonts } from '@/constants/theme';
import { haptics } from '@/lib/haptics';
import type { SeasonAnalytics } from '@/lib/analyticsTypes';

import { Body, GREEN, Kicker, kit, Meter, Mono, Section, Stacked, Sub, Swatch } from './kit';

const FLEX_COLORS: Record<string, string> = { RB: GREEN, TE: 'rgba(255,255,255,0.72)', WR: 'rgba(255,255,255,0.28)', QB: '#ffffff' };

function cellStyle(v: number, top: boolean) {
  if (top && v > 0) return { backgroundColor: GREEN, color: '#06110a' };
  if (v >= 0) return { backgroundColor: `rgba(57,255,20,${(0.1 + (0.3 * Math.min(v, 200)) / 200).toFixed(2)})`, color: '#ffffff' };
  return { backgroundColor: `rgba(255,255,255,${(0.03 + (0.1 * Math.min(-v, 200)) / 200).toFixed(3)})`, color: Elite.soft };
}

// League-wide (canvas artboard "Who carried who"): every team's
// positions against the league's average team, FLEX habits,
// touchdown dependence and NFL stacks. Tapping a team opens it.
export function LeagueTab({ data, myTeamId, onOpenTeam }: { data: SeasonAnalytics; myTeamId: number | null; onOpenTeam: (teamId: number) => void }) {
  const teams = data.teams.filter((t) => t.positions.length);
  const name = (t: (typeof teams)[number]) => t.owner_name ?? t.team_name;
  const carriedCount = new Map<string, number>();
  for (const t of teams) if (t.carried_by) carriedCount.set(t.carried_by, (carriedCount.get(t.carried_by) ?? 0) + 1);
  const flexSlot = data.flex_slots[0] ?? null;
  const flexRows = flexSlot
    ? teams
        .map((t) => ({ t, f: t.flex.find((f) => f.slot === flexSlot) }))
        .filter((x) => x.f && x.f.starts)
        .sort((a, b) => (b.f!.points ?? 0) - (a.f!.points ?? 0))
    : [];
  const tdRows = teams.filter((t) => t.touchdowns).sort((a, b) => b.touchdowns!.share - a.touchdowns!.share);
  const tdMax = Math.max(1, ...tdRows.map((t) => t.touchdowns!.share));
  const stacks = teams
    .filter((t) => t.nfl_teams?.top[0]?.share)
    .sort((a, b) => (b.nfl_teams!.top[0].share ?? 0) - (a.nfl_teams!.top[0].share ?? 0))
    .slice(0, 6);
  const mine = (id: number) => id === myTeamId;

  return (
    <View style={styles.stack}>
      <View style={styles.chips}>
        {[...carriedCount.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([pos, n]) => (
            <View key={pos} style={styles.countChip}>
              <Text style={styles.countText}>{`${pos}-carried ${n}`}</Text>
            </View>
          ))}
      </View>

      <Section title="Who carried who" aside="vs league avg">
        <View style={styles.gridRow}>
          <View style={styles.teamCol}>
            <Kicker>Team</Kicker>
          </View>
          {data.positions.map((p) => (
            <View key={p} style={styles.cellHead}>
              <Text style={styles.headText}>{p}</Text>
            </View>
          ))}
        </View>
        {teams.map((t) => (
          <Pressable
            key={t.team_id}
            accessibilityRole="button"
            accessibilityLabel={`${name(t)}, carried by ${t.carried_by ?? 'nothing'}. Open their season`}
            onPress={() => {
              haptics.select();
              onOpenTeam(t.team_id);
            }}
            style={({ pressed }) => [styles.gridRow, pressed && styles.pressed]}>
            <View style={styles.teamCol}>
              <Text style={[styles.owner, mine(t.team_id) && kit.nameLit]} numberOfLines={1}>
                {name(t)}
              </Text>
              <Text style={styles.teamSmall} numberOfLines={1}>
                {t.team_name}
              </Text>
            </View>
            {data.positions.map((p) => {
              const row = t.positions.find((x) => x.position === p);
              const v = row?.vs_league ?? 0;
              const s = cellStyle(v, p === t.carried_by);
              return (
                <View key={p} style={[styles.cell, { backgroundColor: s.backgroundColor }]}>
                  <Text style={[styles.cellText, { color: s.color }, p === t.carried_by && styles.cellTop]}>{`${v >= 0 ? '+' : '−'}${Math.round(Math.abs(v))}`}</Text>
                </View>
              );
            })}
          </Pressable>
        ))}
        <Body small>Each position’s points against the league’s average team. The lit cell is what carried them. Tap a team to open its season.</Body>
      </Section>

      {flexRows.length > 0 && (
        <Section title="FLEX habits" aside="starts by position">
          <View style={styles.legend}>
            {['RB', 'TE', 'WR'].map((p) => (
              <View key={p} style={kit.row}>
                <Swatch color={FLEX_COLORS[p]} />
                <Text style={styles.legendText}>{p}</Text>
              </View>
            ))}
          </View>
          {flexRows.map(({ t, f }) => (
            <View key={t.team_id} style={styles.barRow}>
              <Text style={[styles.owner, styles.ownerCol, mine(t.team_id) && kit.nameLit]} numberOfLines={1}>
                {name(t)}
              </Text>
              <View style={kit.half}>
                <Stacked height={14} parts={f!.by_position.map((b) => ({ value: b.starts, color: FLEX_COLORS[b.position] ?? 'rgba(255,255,255,0.5)' }))} />
              </View>
              <View style={styles.val}>
                <Mono>{f!.points.toFixed(1)}</Mono>
              </View>
            </View>
          ))}
        </Section>
      )}

      {tdRows.length > 0 && (
        <Section title="Touchdown-dependent" aside="share of points">
          <Body small>How much of each team’s starting points came from touchdowns. The higher it runs, the more a cold week stings.</Body>
          {tdRows.map((t) => (
            <View key={t.team_id} style={styles.barRow}>
              <Text style={[styles.owner, styles.ownerCol, mine(t.team_id) && kit.nameLit]} numberOfLines={1}>
                {name(t)}
              </Text>
              <Meter pct={(t.touchdowns!.share / tdMax) * 100} lit={mine(t.team_id)} />
              <View style={styles.val}>
                <Mono>{`${t.touchdowns!.share.toFixed(1)}%`}</Mono>
              </View>
            </View>
          ))}
        </Section>
      )}

      {stacks.length > 0 && (
        <Section title="NFL stacks" aside="top team · share">
          <View style={styles.tiles}>
            {stacks.map((t, i) => (
              <Sub key={t.team_id} lit={i === 0} style={styles.tile}>
                <Kicker>{name(t)}</Kicker>
                <Text style={styles.stackTeam}>{t.nfl_teams!.top[0].team}</Text>
                <Mono dim>{`${t.nfl_teams!.top[0].share?.toFixed(1)}% of the points`}</Mono>
              </Sub>
            ))}
          </View>
        </Section>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  countChip: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4, backgroundColor: 'rgba(255,255,255,0.08)' },
  countText: { fontFamily: Fonts.mono, fontSize: 11, color: Elite.cream },
  gridRow: { flexDirection: 'row', gap: 3, minHeight: 44, alignItems: 'stretch' },
  pressed: { opacity: 0.7 },
  teamCol: { width: 86, justifyContent: 'center', paddingRight: 4 },
  cellHead: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  headText: { fontFamily: Fonts.mono, fontSize: 11, color: Elite.soft },
  owner: { color: Elite.cream, fontSize: 13, fontWeight: '600' },
  teamSmall: { color: Elite.soft, fontSize: 10 },
  cell: { flex: 1, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
  cellText: { fontFamily: Fonts.mono, fontSize: 11 },
  cellTop: { fontWeight: '700' },
  legend: { flexDirection: 'row', gap: 14 },
  legendText: { color: Elite.cream, fontSize: 12 },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 28 },
  ownerCol: { width: 70 },
  val: { width: 52, alignItems: 'flex-end' },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: { flexBasis: '47%', flexGrow: 1 },
  stackTeam: { fontFamily: ANTON, fontSize: 28, color: Elite.cream },
});
