import { StyleSheet, View, type DimensionValue } from 'react-native';

import { Elite, EliteCard } from '@/components/elite/Elite';
import { Text } from '@/components/Text';
import { Fonts } from '@/constants/theme';
import type { SeasonAnalytics, TeamAnalytics } from '@/lib/analyticsTypes';

import { Big, Body, GREEN, Kicker, kit, Mono, ordinal, record, Section, signed, Sub } from './kit';

// League-wide luck (canvas artboard "Luck"): real wins against the wins
// a team's points earned (all-play), schedule swap, close games, and
// steady vs streaky.
export function LuckTab({ data, myTeamId }: { data: SeasonAnalytics; myTeamId: number | null }) {
  const name = (id: number) => {
    const t = data.teams.find((x) => x.team_id === id);
    return t?.owner_name ?? t?.team_name ?? '—';
  };
  const games = (t: TeamAnalytics) => (t.luck.record ? t.luck.record.wins + t.luck.record.losses + t.luck.record.ties : 0);
  const rows = data.teams
    .filter((t) => t.luck.all_play && t.luck.record && t.luck.wins_above_expected !== null)
    .map((t) => ({ t, wins: t.luck.record!.wins + t.luck.record!.ties / 2, earned: (t.luck.all_play!.pct / 100) * games(t), luck: t.luck.wins_above_expected! }))
    .sort((a, b) => b.luck - a.luck);
  const n = Math.max(1, ...rows.map((r) => games(r.t)));
  const pct = (w: number) => `${(w / n) * 100}%` as DimensionValue;
  const lucky = rows[0];
  const unlucky = rows.at(-1);
  const sched = data.teams.filter((t) => t.schedule);
  const close = data.teams.filter((t) => t.close_games.wins + t.close_games.losses > 0);
  const clutch = [...close].sort((a, b) => b.close_games.wins - b.close_games.losses - (a.close_games.wins - a.close_games.losses))[0];
  const shaky = [...close].sort((a, b) => a.close_games.wins - a.close_games.losses - (b.close_games.wins - b.close_games.losses))[0];
  const weekly = data.teams.filter((t) => t.weekly && t.weekly.games > 1);
  const steady = [...weekly].sort((a, b) => a.weekly!.spread - b.weekly!.spread)[0];
  const streaky = [...weekly].sort((a, b) => b.weekly!.spread - a.weekly!.spread)[0];
  const mine = (id: number) => id === myTeamId;

  if (!rows.length) return <Body>No head-to-head games finished yet.</Body>;

  return (
    <View style={styles.stack}>
      <View style={kit.grid2}>
        {lucky && (
          <EliteCard tone="green" style={[styles.card, kit.half]}>
            <Kicker lit>Luckiest</Kicker>
            <Big size={38}>{signed(lucky.luck)}</Big>
            <Text style={kit.name}>{`${name(lucky.t.team_id)} · ${record(lucky.t.luck.record)}`}</Text>
            <Body small>{`${lucky.t.ranks.points_for ? `${ordinal(lucky.t.ranks.points_for)} in scoring. ` : ''}The points earned ${lucky.earned.toFixed(1)} wins.`}</Body>
          </EliteCard>
        )}
        {unlucky && unlucky !== lucky && (
          <EliteCard style={[styles.card, kit.half]}>
            <Kicker>Unluckiest</Kicker>
            <Big size={38}>{signed(unlucky.luck)}</Big>
            <Text style={kit.name}>{`${name(unlucky.t.team_id)} · ${record(unlucky.t.luck.record)}`}</Text>
            <Body small>{`${unlucky.t.ranks.all_play ? `${ordinal(unlucky.t.ranks.all_play)} vs everyone. ` : ''}The points earned ${unlucky.earned.toFixed(1)} wins.`}</Body>
          </EliteCard>
        )}
      </View>

      <Section title="Real vs earned" aside="wins">
        <Body small>Play every team every week and see how often the score wins. That rate times the games played is the record the points earned.</Body>
        <View style={styles.legend}>
          <View style={kit.row}>
            <View style={styles.dotReal} />
            <Text style={styles.legendText}>Real record</Text>
          </View>
          <View style={kit.row}>
            <View style={styles.dotEarned} />
            <Text style={styles.legendText}>Earned</Text>
          </View>
        </View>
        {rows.map((r) => {
          const lo = Math.min(r.wins, r.earned);
          const hi = Math.max(r.wins, r.earned);
          return (
            <View key={r.t.team_id} style={styles.row} accessible accessibilityLabel={`${name(r.t.team_id)}: ${r.wins} real wins, ${r.earned.toFixed(1)} earned, ${signed(r.luck)}`}>
              <Text style={[styles.owner, mine(r.t.team_id) && kit.nameLit]} numberOfLines={1}>
                {name(r.t.team_id)}
              </Text>
              <View style={styles.track}>
                <View style={styles.rail} />
                <View style={[styles.span, { left: pct(lo), width: pct(hi - lo), backgroundColor: r.wins >= r.earned ? GREEN : 'rgba(255,255,255,0.35)' }]} />
                <View style={[styles.dotEarned, styles.abs, { left: pct(r.earned) }]} />
                <View style={[styles.dotReal, styles.abs, { left: pct(r.wins) }]} />
              </View>
              <View style={styles.val}>
                <Mono lit={r.luck >= 1}>{signed(r.luck)}</Mono>
              </View>
            </View>
          );
        })}
      </Section>

      {sched.length > 0 && (
        <Section title="Schedule swap" aside="wins">
          <Body small>Every team’s scores, played against every other team’s schedule: the real record, the best schedule it could have had, and the worst.</Body>
          <View style={styles.schedHead}>
            <Text style={[styles.headCell, styles.owner]}>Team</Text>
            <Text style={[styles.headCell, styles.realCol]}>Real</Text>
            <Text style={[styles.headCell, kit.half]}>Best</Text>
            <Text style={[styles.headCell, kit.half]}>Worst</Text>
          </View>
          {sched.map((t) => (
            <View key={t.team_id} style={[styles.row, styles.schedRow]}>
              <Text style={[styles.owner, mine(t.team_id) && kit.nameLit]} numberOfLines={1}>
                {name(t.team_id)}
              </Text>
              <View style={styles.realCol}>
                <Mono>{record(t.schedule!.own)}</Mono>
              </View>
              <Text style={[styles.schedCell, kit.half]} numberOfLines={1}>
                <Text style={styles.litMono}>{record(t.schedule!.best)}</Text> {name(t.schedule!.best.team_id)}
              </Text>
              <Text style={[styles.schedCell, kit.half]} numberOfLines={1}>
                <Text style={styles.mono}>{record(t.schedule!.worst)}</Text> {name(t.schedule!.worst.team_id)}
              </Text>
            </View>
          ))}
        </Section>
      )}

      {clutch && shaky && clutch !== shaky && (
        <Section title="Close games" aside="decided by under 10">
          <View style={kit.grid2}>
            <Sub lit>
              <Kicker lit>Ice in the veins</Kicker>
              <Big size={30}>{`${clutch.close_games.wins}–${clutch.close_games.losses}`}</Big>
              <Body small>{name(clutch.team_id)}</Body>
            </Sub>
            <Sub>
              <Kicker>Can’t close</Kicker>
              <Big size={30}>{`${shaky.close_games.wins}–${shaky.close_games.losses}`}</Big>
              <Body small>{name(shaky.team_id)}</Body>
            </Sub>
          </View>
        </Section>
      )}

      {steady && streaky && steady !== streaky && (
        <Section title="Steady or streaky">
          <Body small>How far a team’s score swings from its average, week to week.</Body>
          <View style={kit.grid2}>
            <Sub>
              <Kicker>Steadiest</Kicker>
              <Big size={30}>{`±${steady.weekly!.spread.toFixed(1)}`}</Big>
              <Body small>{`${name(steady.team_id)} · ${Math.round(steady.weekly!.worst)} to ${Math.round(steady.weekly!.best)}`}</Body>
            </Sub>
            <Sub>
              <Kicker>Streakiest</Kicker>
              <Big size={30}>{`±${streaky.weekly!.spread.toFixed(1)}`}</Big>
              <Body small>{`${name(streaky.team_id)} · ${Math.round(streaky.weekly!.worst)} to ${Math.round(streaky.weekly!.best)}`}</Body>
            </Sub>
          </View>
        </Section>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  card: { padding: 16, gap: 6 },
  legend: { flexDirection: 'row', gap: 16 },
  legendText: { color: Elite.cream, fontSize: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 32 },
  owner: { width: 66, color: Elite.cream, fontSize: 13, fontWeight: '600' },
  track: { flex: 1, height: 16, justifyContent: 'center' },
  rail: { height: 2, backgroundColor: 'rgba(255,255,255,0.06)' },
  span: { position: 'absolute', height: 4, borderRadius: 2 },
  abs: { position: 'absolute', marginLeft: -6 },
  dotReal: { width: 12, height: 12, borderRadius: 6, backgroundColor: '#ffffff' },
  dotEarned: { width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: Elite.soft, backgroundColor: Elite.deep },
  val: { width: 44, alignItems: 'flex-end' },
  schedHead: { flexDirection: 'row', gap: 10 },
  headCell: { fontFamily: Fonts.mono, fontSize: 11, color: Elite.soft },
  realCol: { width: 40 },
  schedRow: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.08)' },
  schedCell: { fontSize: 12, color: Elite.soft },
  litMono: { fontFamily: Fonts.mono, color: GREEN },
  mono: { fontFamily: Fonts.mono, color: Elite.cream },
});
