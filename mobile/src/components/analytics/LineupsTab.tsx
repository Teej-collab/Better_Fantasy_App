import { StyleSheet, View } from 'react-native';

import { ANTON, Elite, EliteCard } from '@/components/elite/Elite';
import { Text } from '@/components/Text';
import type { SeasonAnalytics } from '@/lib/analyticsTypes';

import { Big, Body, Diverging, Kicker, kit, Meter, Mono, Section, signed, Sub } from './kit';

// League-wide lineup decisions (canvas artboard "Lineup IQ"): the bench
// loss that hurt most, the efficiency ranking, gut vs projections, dead
// starts and the players who should have started.
export function LineupsTab({ data, myTeamId }: { data: SeasonAnalytics; myTeamId: number | null }) {
  const name = (id: number) => {
    const t = data.teams.find((x) => x.team_id === id);
    return t?.owner_name ?? t?.team_name ?? '—';
  };
  const lined = data.teams.filter((t) => t.lineup && t.lineup.efficiency !== null);
  if (!lined.length) {
    return <Body>This league’s lineups are set automatically (best ball), so there are no lineup decisions to grade.</Body>;
  }
  const ranking = [...lined].sort((a, b) => (b.lineup!.efficiency ?? 0) - (a.lineup!.efficiency ?? 0));
  const effs = ranking.map((t) => t.lineup!.efficiency ?? 0);
  const floor = Math.max(0, Math.floor((Math.min(...effs) - 5) / 5) * 5);
  const losses = lined.flatMap((t) => t.lineup!.bench_losses.map((b) => ({ ...b, team_id: t.team_id })));
  const worst = losses.length ? losses.reduce((a, b) => (b.best - b.opp_score > a.best - a.opp_score ? b : a)) : null;
  const totalLosses = data.teams.reduce((a, t) => a + (t.luck.record?.losses ?? 0), 0);
  const byLosses = [...lined].sort((a, b) => b.lineup!.bench_losses.length - a.lineup!.bench_losses.length);
  const mostLosses = byLosses[0]?.lineup!.bench_losses.length ?? 0;
  const gut = data.teams.filter((t) => t.gut).sort((a, b) => b.gut!.net - a.gut!.net);
  const gutMax = Math.max(1, ...gut.map((t) => Math.abs(t.gut!.net)));
  const dead = data.teams.filter((t) => t.dead_starts);
  const deadTotal = dead.reduce((a, t) => a + t.dead_starts!.count, 0);
  const deadMost = [...dead].sort((a, b) => b.dead_starts!.count - a.dead_starts!.count)[0];
  const deadCost = [...dead].sort((a, b) => b.dead_starts!.points_lost - a.dead_starts!.points_lost)[0];
  const shs = data.teams
    .filter((t) => t.players.should_have_started)
    .map((t) => ({ ...t.players.should_have_started!, team_id: t.team_id }))
    .sort((a, b) => b.points - a.points)
    .slice(0, 6);
  const mine = (id: number) => id === myTeamId;

  return (
    <View style={styles.stack}>
      {worst && (
        <EliteCard tone="green" style={styles.card}>
          <Kicker lit>The one that hurt most</Kicker>
          <Body>{`${name(worst.team_id)}, week ${worst.week}. Lost ${worst.score.toFixed(1)}–${worst.opp_score.toFixed(1)} with a ${worst.best.toFixed(1)} lineup sitting on the bench.`}</Body>
          <View style={kit.grid2}>
            <View style={kit.half}>
              <Kicker>Scored</Kicker>
              <Big size={28}>{worst.score.toFixed(1)}</Big>
            </View>
            <View style={kit.half}>
              <Kicker>Opponent</Kicker>
              <Big size={28}>{worst.opp_score.toFixed(1)}</Big>
            </View>
            <View style={kit.half}>
              <Kicker>Could have</Kicker>
              <Big size={28} lit>
                {worst.best.toFixed(1)}
              </Big>
            </View>
          </View>
          <Body small>{`A win by ${(worst.best - worst.opp_score).toFixed(1)}, left on the bench.`}</Body>
        </EliteCard>
      )}

      <Section title="The ranking" aside="left on bench">
        {ranking.map((t, i) => (
          <View key={t.team_id} style={styles.rankRow}>
            <View style={styles.rank}>
              <Mono dim>{String(i > 0 && effs[i] === effs[i - 1] ? ranking.findIndex((x) => x.lineup!.efficiency === effs[i]) + 1 : i + 1)}</Mono>
            </View>
            <Text style={[styles.owner, mine(t.team_id) && kit.nameLit]} numberOfLines={1}>
              {name(t.team_id)}
            </Text>
            <Meter pct={(((t.lineup!.efficiency ?? 0) - floor) / (100 - floor)) * 100} lit={mine(t.team_id)} />
            <View style={styles.val}>
              <Mono>{`${t.lineup!.efficiency?.toFixed(1)}%`}</Mono>
            </View>
            <View style={styles.valSm}>
              <Mono dim>{String(Math.round(t.lineup!.left_on_bench))}</Mono>
            </View>
          </View>
        ))}
        <Body small>{`Bars start at ${floor}%.`}</Body>
      </Section>

      <EliteCard style={styles.card}>
        <View style={kit.row}>
          <Big size={52}>{String(losses.length)}</Big>
          <View style={kit.half}>
            <Body>{`of the league’s ${totalLosses} losses, the loser’s bench had the win.`}</Body>
          </View>
        </View>
        {mostLosses > 0 && (
          <Sub>
            <Kicker>Most</Kicker>
            <Body>{`${byLosses.filter((t) => t.lineup!.bench_losses.length === mostLosses).map((t) => name(t.team_id)).join(', ')} · ${mostLosses}`}</Body>
          </Sub>
        )}
      </EliteCard>

      {gut.length > 0 && (
        <Section title="Gut vs projections" aside="net pts">
          <Body small>Every week a manager’s lineup differed from the one the projections would set: what the manager’s lineup scored minus what the projections’ would have.</Body>
          {gut.map((t) => (
            <View key={t.team_id} style={styles.rankRow}>
              <Text style={[styles.owner, mine(t.team_id) && kit.nameLit]} numberOfLines={1}>
                {name(t.team_id)}
              </Text>
              <Diverging value={t.gut!.net} max={gutMax} />
              <View style={styles.val}>
                <Mono lit={t.gut!.net > 0}>{signed(t.gut!.net)}</Mono>
              </View>
            </View>
          ))}
        </Section>
      )}

      {dead.length > 0 && deadMost && (
        <EliteCard style={styles.card}>
          <View style={kit.row}>
            <Big size={52}>{String(deadTotal)}</Big>
            <View style={kit.half}>
              <Body>starters didn’t play this season: a bye, an injury, a late scratch.</Body>
            </View>
          </View>
          {deadMost.dead_starts!.count > 0 && (
            <View style={kit.grid2}>
              <Sub>
                <Kicker>Most</Kicker>
                <Body small>{`${name(deadMost.team_id)} · ${deadMost.dead_starts!.count}`}</Body>
              </Sub>
              {deadCost && deadCost.dead_starts!.points_lost > 0 && (
                <Sub>
                  <Kicker>Cost most</Kicker>
                  <Body small>{`${name(deadCost.team_id)} · ${deadCost.dead_starts!.points_lost.toFixed(1)} pts left on the bench`}</Body>
                </Sub>
              )}
            </View>
          )}
        </EliteCard>
      )}

      {shs.length > 0 && (
        <Section title="Should have started">
          <Body small>Points a benched player scored in the weeks the best lineup needed that player.</Body>
          {shs.map((s) => (
            <View key={`${s.team_id}-${s.name}`} style={styles.shsRow}>
              <Text style={styles.pos}>{s.position ?? '—'}</Text>
              <View style={kit.half}>
                <Text style={kit.name}>{s.name}</Text>
                <Body small>{`${name(s.team_id)}’s bench · ${s.weeks} weeks`}</Body>
              </View>
              <Big size={22}>{s.points.toFixed(1)}</Big>
            </View>
          ))}
        </Section>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  card: { padding: 18, gap: 12 },
  rankRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 30 },
  rank: { width: 22 },
  owner: { width: 66, color: Elite.cream, fontSize: 13, fontWeight: '600' },
  val: { width: 52, alignItems: 'flex-end' },
  valSm: { width: 34, alignItems: 'flex-end' },
  shsRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.1)' },
  pos: { fontFamily: ANTON, fontSize: 18, color: Elite.soft, width: 36 },
});
