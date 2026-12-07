import { StyleSheet, View } from 'react-native';

import { EliteCard } from '@/components/elite/Elite';
import { Text } from '@/components/Text';
import type { SeasonAnalytics, TeamAnalytics } from '@/lib/analyticsTypes';

import { Big, Body, Diverging, GREEN, Kicker, kit, Mono, Section, signed, Stacked, Sub, Swatch, fmt1 } from './kit';

const SEGMENTS = [
  { key: 'draft', label: 'Draft', color: GREEN },
  { key: 'pickup', label: 'Pickups', color: 'rgba(255,255,255,0.72)' },
  { key: 'trade', label: 'Trades', color: 'rgba(255,255,255,0.4)' },
  { key: 'unrecorded', label: 'Unrecorded', color: 'rgba(255,255,255,0.14)' },
] as const;

// How a team was built (canvas artboard "How the team was built"):
// draft-day DNA, every pick against its round, the waiver wire and the
// trade ledger.
export function BuildTab({ data, team, isMe }: { data: SeasonAnalytics; team: TeamAnalytics; isMe: boolean }) {
  const who = isMe ? 'You' : (team.owner_name ?? team.team_name);
  const nameOf = (teamId: number) => {
    const t = data.teams.find((x) => x.team_id === teamId);
    return t?.owner_name ?? t?.team_name ?? '—';
  };
  const dna = team.dna;
  const dr = team.draft;
  const wv = team.waivers;
  const tr = team.trades;
  const rounds = dr?.by_round.filter((p) => p.vs_round !== null) ?? [];
  const maxVs = Math.max(1, ...rounds.map((p) => Math.abs(p.vs_round ?? 0)));

  return (
    <View style={styles.stack}>
      {dna ? (
        <EliteCard tone="green" style={styles.card}>
          <Kicker lit>Draft-day DNA</Kicker>
          <View style={kit.row}>
            <Big size={64} lit>{`${dna.share.draft?.toFixed(1) ?? '—'}%`}</Big>
            <View style={kit.half}>
              <Body small>of the starters’ points came from the draft</Body>
            </View>
          </View>
          <Stacked parts={SEGMENTS.map((s) => ({ value: dna.share[s.key] ?? 0, color: s.color }))} />
          <View style={styles.legend}>
            {SEGMENTS.map((s) => (
              <View key={s.key} style={[kit.row, styles.legendItem]}>
                <Swatch color={s.color} />
                <Text style={styles.legendLabel}>{s.label}</Text>
                <Mono dim>{`${dna.share[s.key]?.toFixed(1) ?? '0.0'}%`}</Mono>
              </View>
            ))}
          </View>
          <View style={[kit.row, kit.divider]}>
            <Big size={36}>{`${dna.still_rostered}/${dna.drafted}`}</Big>
            <View style={kit.half}>
              <Body small>
                {dna.still_rostered === dna.drafted
                  ? 'Every draft pick is still on the roster.'
                  : `draft picks still on the roster in week ${dna.last_week ?? ''}. The rest were dropped or traded.`}
              </Body>
            </View>
          </View>
          {(dna.share.unrecorded ?? 0) > 0 && (
            <Body small>Unrecorded: players with no draft pick, add or trade on file (the league’s move log can start after the season did).</Body>
          )}
        </EliteCard>
      ) : (
        <EliteCard style={styles.card}>
          <Kicker>Draft-day DNA</Kicker>
          <Body>This season’s draft isn’t on file, so there’s no telling which points came from the draft.</Body>
        </EliteCard>
      )}

      {dr && (
        <Section title="The draft" aside={dr.rank ? `#${dr.rank} of ${data.teams.length}` : undefined}>
          <View style={kit.row}>
            <Big size={48}>{fmt1(dr.points)}</Big>
            <View style={kit.half}>
              <Body small>points from drafted players</Body>
            </View>
          </View>
          <Body>{`${dr.hits} of ${dr.picks} picks started at least 3 weeks for ${isMe ? 'you' : who}.`}</Body>
          <View style={kit.grid2}>
            <Sub lit={!!dr.best}>
              <Kicker lit={!!dr.best}>Best pick</Kicker>
              <Text style={kit.name}>{dr.best?.name ?? 'None'}</Text>
              <Body small>{dr.best ? `Round ${dr.best.round}` : 'No pick beat its round'}</Body>
              <Big size={22}>{dr.best ? signed(dr.best.vs_round ?? 0) : '—'}</Big>
            </Sub>
            <Sub>
              <Kicker>Bust</Kicker>
              <Text style={kit.name}>{dr.bust?.name ?? 'No bust'}</Text>
              <Body small>{dr.bust ? `Round ${dr.bust.round}` : 'Every early pick beat its round'}</Body>
              <Big size={22}>{dr.bust ? signed(dr.bust.vs_round ?? 0) : '—'}</Big>
            </Sub>
          </View>
          {dr.keepers.map((k) => (
            <View key={k.pick} style={styles.keeper}>
              <Kicker>Kept</Kicker>
              <Text style={[kit.name, kit.half]}>{k.name}</Text>
              <Mono>{`${k.points.toFixed(1)} pts`}</Mono>
            </View>
          ))}
          <Kicker>Every pick vs its round’s average</Kicker>
          {rounds.map((p) => (
            <View key={p.pick} style={styles.roundRow} accessible accessibilityLabel={`Round ${p.round}, ${p.name}, ${p.points.toFixed(1)} points, ${signed(p.vs_round ?? 0)} versus the round`}>
              <View style={styles.rnd}>
                <Mono dim size={11}>{`R${p.round}`}</Mono>
              </View>
              <Text style={[styles.roundName, kit.half]} numberOfLines={1}>
                {p.name} <Text style={styles.pos}>{p.position ?? ''}</Text>
              </Text>
              <View style={styles.pts}>
                <Mono>{p.points.toFixed(1)}</Mono>
              </View>
              <View style={styles.bar}>
                <Diverging value={p.vs_round ?? 0} max={maxVs} />
              </View>
            </View>
          ))}
        </Section>
      )}

      {wv && (
        <Section title="Waiver wire" aside={`${wv.adds} adds · ${wv.drops} drops`}>
          <View style={kit.grid2}>
            <Sub>
              <Kicker>Adds</Kicker>
              <Big size={28}>{String(wv.adds)}</Big>
            </Sub>
            <Sub>
              <Kicker>Starters</Kicker>
              <Big size={28}>{String(wv.became_starters)}</Big>
            </Sub>
            <Sub>
              <Kicker>Points</Kicker>
              <Big size={28}>{wv.points.toFixed(0)}</Big>
            </Sub>
          </View>
          <Body>
            {wv.adds === 0
              ? 'Not a single waiver claim or free agent all season.'
              : wv.best
                ? `Best pickup: ${wv.best.name} (${wv.best.position ?? '—'}), ${wv.best.points.toFixed(1)} points in ${wv.best.starts} starts. ${wv.became_starters} pickups started at least 3 weeks.`
                : `${wv.became_starters} pickups started at least 3 weeks.`}
          </Body>
          {wv.faab_spent !== null && (
            <Body small>{`$${wv.faab_spent} of FAAB spent${wv.points_per_dollar !== null ? `: ${wv.points_per_dollar.toFixed(2)} points a dollar` : ''}.`}</Body>
          )}
        </Section>
      )}

      {tr && (
        <Section title="Trades" aside={`${tr.trades} ${tr.trades === 1 ? 'trade' : 'trades'}`}>
          <Body>
            {tr.trades === 0
              ? `${who} didn’t make a trade this season.`
              : tr.net >= 0
                ? `Came out ahead by ${tr.net.toFixed(1)} points: what came in has outscored what went out.`
                : `Came out behind by ${Math.abs(tr.net).toFixed(1)} points: what went out has outscored what came in.`}
          </Body>
          {data.trades.length > 0 && <Kicker>Every trade this season · points as a starter since</Kicker>}
          {data.trades.map((t, i) => (
            <View key={i} style={kit.grid2}>
              {t.sides.map((s) => (
                <Sub key={s.team_id} lit={s.net > 0}>
                  <Text style={[kit.name, s.team_id === team.team_id && kit.nameLit]}>{`${nameOf(s.team_id)} got`}</Text>
                  <Body small>{s.got.map((g) => g.name).join(', ')}</Body>
                  <Big size={20}>{`${s.points.toFixed(1)} · ${signed(s.net)}`}</Big>
                </Sub>
              ))}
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
  legend: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 8 },
  legendItem: { width: '50%', gap: 8 },
  legendLabel: { color: '#f2f3ee', fontSize: 13 },
  keeper: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: 'rgba(255,255,255,0.04)', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  roundRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 30, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.08)' },
  rnd: { width: 30 },
  roundName: { color: '#f2f3ee', fontSize: 13 },
  pos: { fontSize: 10, color: 'rgba(242,243,238,0.65)' },
  pts: { width: 46, alignItems: 'flex-end' },
  bar: { width: 92, flexDirection: 'row' },
});
