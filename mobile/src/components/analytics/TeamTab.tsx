import { StyleSheet, View } from 'react-native';

import { ANTON, Elite, EliteCard } from '@/components/elite/Elite';
import { Text } from '@/components/Text';
import { Fonts } from '@/constants/theme';
import type { SeasonAnalytics, TeamAnalytics } from '@/lib/analyticsTypes';

import { Big, Body, Chip, Diverging, GREEN, Kicker, kit, Meter, Mono, ordinal, POSITION_WORDS, record, Section, signed, Stacked, Sub, Swatch, fmt1 } from './kit';

const FLEX_COLORS: Record<string, string> = { RB: GREEN, TE: 'rgba(255,255,255,0.72)', WR: 'rgba(255,255,255,0.28)', QB: '#ffffff' };
const lastName = (n: string) => n.split(' ').slice(-1)[0];

// One team's season (canvas artboard "Team season"): what carried it,
// lineup IQ, gut vs projections, FLEX, top starters, luck, schedule
// swap and where the points came from. Any team, league-wide.
export function TeamTab({ data, team, isMe }: { data: SeasonAnalytics; team: TeamAnalytics; isMe: boolean }) {
  const who = isMe ? 'Your' : `${team.owner_name ?? team.team_name}’s`;
  const nameOf = (teamId: number) => {
    const t = data.teams.find((x) => x.team_id === teamId);
    return t?.owner_name ?? t?.team_name ?? '—';
  };
  const carried = team.positions.find((p) => p.position === team.carried_by) ?? null;
  const weak = team.positions.length ? team.positions.reduce((a, b) => (b.vs_league < a.vs_league ? b : a)) : null;
  const maxPos = Math.max(1, ...team.positions.map((p) => Math.abs(p.vs_league)));
  const L = team.lineup;
  const g = team.gut;
  const flex = team.flex[0] ?? null;
  const top = team.players.top_starters;
  const sch = team.schedule;
  const ap = team.luck.all_play;
  const pf = team.weekly ? team.weekly.average * team.weekly.games : null;

  return (
    <View style={styles.stack}>
      <View style={styles.titleBlock}>
        <Kicker>{`${isMe ? 'Your season' : `${team.owner_name ?? 'Their'} season`} · weeks ${data.weeks[0] ?? 1}–${data.weeks.at(-1) ?? ''}`}</Kicker>
        <Text style={styles.teamName} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.7}>
          {team.team_name.toUpperCase()}
        </Text>
        <View style={kit.row}>
          <Body>{`${team.owner_name ?? ''} · ${record(team.luck.record)}${pf !== null ? ` · ${fmt1(pf)} pts` : ''}`}</Body>
          {team.ranks.points_for ? <Chip lit={team.ranks.points_for <= 3}>{`#${team.ranks.points_for} in points`}</Chip> : null}
        </View>
      </View>

      {carried && (
        <EliteCard tone="green" style={styles.hero}>
          <Kicker lit>Carried by</Kicker>
          <View style={styles.heroRow}>
            <Text style={styles.heroPos}>{carried.position}</Text>
            <View style={styles.heroSide}>
              <Big size={38}>{signed(carried.vs_league)}</Big>
              <Body small>{`over the league’s average ${POSITION_WORDS[carried.position] ?? carried.position}`}</Body>
            </View>
          </View>
          <Body>{`${who} ${POSITION_WORDS[carried.position] ?? carried.position} scored ${carried.share?.toFixed(1) ?? '—'}% of the points, ${ordinal(carried.rank)} in the league.`}</Body>
          <View style={styles.chips}>
            {top
              .filter((p) => p.position === carried.position)
              .slice(0, 3)
              .map((p) => (
                <Chip key={p.name}>{`${lastName(p.name)} ${p.points.toFixed(1)}`}</Chip>
              ))}
          </View>
          {weak && weak.vs_league < 0 && (
            <View style={[kit.between, kit.divider]}>
              <View>
                <Kicker>Weak spot</Kicker>
                <Body>{`${weak.position} · ${signed(weak.vs_league)} vs the league average`}</Body>
              </View>
              <Chip>{`#${weak.rank} of ${data.teams.length}`}</Chip>
            </View>
          )}
        </EliteCard>
      )}

      {team.positions.length > 0 && (
        <Section title="Points by position" aside="vs league avg">
          {team.positions.map((p) => (
            <View key={p.position} style={styles.posRow} accessible accessibilityLabel={`${p.position}: ${signed(p.vs_league)} versus league average, rank ${p.rank}`}>
              <View style={styles.posLabel}>
                <Text style={kit.posLabel}>{p.position}</Text>
                <Mono dim size={10}>{`${p.share?.toFixed(1) ?? '—'}%`}</Mono>
              </View>
              <Diverging value={p.vs_league} max={maxPos} />
              <View style={styles.posVal}>
                <Mono lit={p.vs_league >= 0}>{signed(p.vs_league)}</Mono>
              </View>
              <View style={styles.posRank}>
                <Mono dim size={11}>{`#${p.rank}`}</Mono>
              </View>
            </View>
          ))}
        </Section>
      )}

      {L && L.efficiency !== null && (
        <Section title="Lineup IQ" aside={team.ranks.efficiency ? `#${team.ranks.efficiency} of ${data.teams.length}` : undefined}>
          <View style={kit.row}>
            <Big size={56}>{`${L.efficiency.toFixed(1)}%`}</Big>
            <View style={kit.half}>
              <Body small>of the best possible lineup</Body>
            </View>
          </View>
          <Meter pct={L.efficiency} height={10} />
          <Body>{`Started ${fmt1(L.points)} of a possible ${fmt1(L.best_possible)}. ${L.left_on_bench.toFixed(1)} left on the bench${team.ranks.left_on_bench ? `, ${ordinal(team.ranks.left_on_bench)} fewest in the league` : ''}.`}</Body>
          <Kicker>{L.bench_losses.length ? `${L.bench_losses.length} ${L.bench_losses.length === 1 ? 'loss' : 'losses'} the bench would have won` : 'No loss the bench could have won'}</Kicker>
          {L.bench_losses.map((b) => (
            <View key={b.week} style={[styles.lossRow]}>
              <Text style={styles.wk}>{`WK ${b.week}`}</Text>
              <View style={kit.half}>
                <Body small>{`Lost ${b.score.toFixed(1)}–${b.opp_score.toFixed(1)}`}</Body>
              </View>
              <Mono>{`best ${b.best.toFixed(1)}`}</Mono>
            </View>
          ))}
          {team.dead_starts && (
            <View style={[kit.row, kit.divider]}>
              <Big size={28}>{String(team.dead_starts.count)}</Big>
              <View style={kit.half}>
                <Body small>
                  {team.dead_starts.count === 0
                    ? 'starters who didn’t play. Every slot was live.'
                    : `${team.dead_starts.count === 1 ? 'starter' : 'starters'} who didn’t play${team.dead_starts.points_lost ? `: ${team.dead_starts.points_lost.toFixed(1)} points sat on the bench instead` : ''}.`}
                </Body>
              </View>
            </View>
          )}
        </Section>
      )}

      {g && (
        <Section title="Gut vs projections" aside="start/sit">
          <View style={kit.row}>
            <Big size={48} lit={g.net > 0}>
              {signed(g.net)}
            </Big>
            <View style={kit.half}>
              <Body small>points from overruling the projections</Body>
            </View>
          </View>
          <Body>{`${g.calls} calls in ${g.weeks} weeks went against the projections: ${g.won} paid off, ${g.lost} didn’t.`}</Body>
          <View style={kit.grid2}>
            {g.best && g.best.net > 0 ? (
              <Sub lit>
                <Kicker lit>{`Best call · wk ${g.best.week}`}</Kicker>
                <Body small>{`${g.best.started.join(', ')} over ${g.best.over.join(', ')}`}</Body>
                <Big size={22}>{signed(g.best.net)}</Big>
              </Sub>
            ) : null}
            {g.worst && g.worst.net < 0 ? (
              <Sub>
                <Kicker>{`Worst call · wk ${g.worst.week}`}</Kicker>
                <Body small>{`${g.worst.started.join(', ')} over ${g.worst.over.join(', ')}`}</Body>
                <Big size={22}>{signed(g.worst.net)}</Big>
              </Sub>
            ) : null}
          </View>
        </Section>
      )}

      {team.players.should_have_started && (
        <EliteCard style={styles.shs}>
          <View style={styles.shsBadge}>
            <Text style={kit.posLabel}>{team.players.should_have_started.position ?? '—'}</Text>
          </View>
          <View style={kit.half}>
            <Kicker>Should have started</Kicker>
            <Text style={styles.shsName}>{team.players.should_have_started.name}</Text>
            <Body small>{`${team.players.should_have_started.points.toFixed(1)} points on the bench in the ${team.players.should_have_started.weeks} weeks the best lineup needed that player.`}</Body>
          </View>
        </EliteCard>
      )}

      {flex && flex.starts > 0 && (
        <Section title={flex.slot === 'RB/WR/TE' ? 'FLEX' : flex.slot} aside={`${flex.starts} starts · ${flex.points.toFixed(1)} pts${team.ranks[`flex:${flex.slot}`] ? ` · #${team.ranks[`flex:${flex.slot}`]}` : ''}`}>
          <Stacked parts={flex.by_position.map((b) => ({ value: b.starts, color: FLEX_COLORS[b.position] ?? 'rgba(255,255,255,0.5)' }))} />
          <View style={styles.legend}>
            {flex.by_position.map((b) => (
              <View key={b.position} style={styles.legendItem}>
                <View style={kit.row}>
                  <Swatch color={FLEX_COLORS[b.position] ?? 'rgba(255,255,255,0.5)'} />
                  <Kicker>{`${b.position} × ${b.starts}`}</Kicker>
                </View>
                <Mono dim>{`${b.points.toFixed(1)} pts`}</Mono>
              </View>
            ))}
          </View>
        </Section>
      )}

      {top.length > 0 && (
        <Section title="Top starters" aside="share of points">
          {top.slice(0, 5).map((p) => (
            <View key={p.name} style={styles.playerRow}>
              <View style={[kit.half, styles.playerMain]}>
                <Text style={kit.name} numberOfLines={1}>
                  {p.name} <Text style={styles.posSmall}>{p.position ?? ''}</Text>
                </Text>
                <Meter pct={((p.share ?? 0) / (top[0].share || 1)) * 100} height={4} />
              </View>
              <View style={styles.num}>
                <Mono>{p.points.toFixed(1)}</Mono>
              </View>
              <View style={styles.numSm}>
                <Mono dim>{`${p.share?.toFixed(1) ?? '—'}%`}</Mono>
              </View>
            </View>
          ))}
        </Section>
      )}

      <Section title="Luck check">
        <View style={kit.grid2}>
          <Sub>
            <Kicker>Real record</Kicker>
            <Big size={34}>{record(team.luck.record)}</Big>
          </Sub>
          <Sub>
            <Kicker>vs everyone</Kicker>
            <Big size={34}>{ap ? `${ap.wins}–${ap.losses}` : '—'}</Big>
          </Sub>
        </View>
        {ap && team.luck.record && (
          <Body>{`Against every team every week: ${ap.pct.toFixed(1)}%${team.ranks.all_play ? `, ${ordinal(team.ranks.all_play)} in the league` : ''}. That’s ${((ap.pct / 100) * (team.luck.record.wins + team.luck.record.losses + team.luck.record.ties)).toFixed(1)} earned wins; the real record is ${signed(team.luck.wins_above_expected ?? 0)} from there.`}</Body>
        )}
        {sch && (
          <View style={[kit.divider, styles.gap8]}>
            <Kicker>Schedule swap</Kicker>
            <View style={kit.grid2}>
              <Sub lit>
                <Kicker lit>{`Best · ${nameOf(sch.best.team_id)}’s`}</Kicker>
                <Big size={28}>{record(sch.best)}</Big>
              </Sub>
              <Sub>
                <Kicker>{`Worst · ${nameOf(sch.worst.team_id)}’s`}</Kicker>
                <Big size={28}>{record(sch.worst)}</Big>
              </Sub>
            </View>
            <Body small>
              {sch.better_schedules === 0
                ? `No schedule in the league would have won more than ${sch.own.wins}.`
                : `${sch.better_schedules} other ${sch.better_schedules === 1 ? 'schedule' : 'schedules'} would have won more than the real ${record(sch.own)}.`}
            </Body>
          </View>
        )}
        <View style={[kit.between, kit.divider]}>
          <View>
            <Kicker>Close games · under 10</Kicker>
            <Big size={26}>{`${team.close_games.wins}–${team.close_games.losses}`}</Big>
          </View>
          {team.weekly && (
            <View style={styles.right}>
              <Kicker>Swing</Kicker>
              <Big size={26}>{`±${team.weekly.spread.toFixed(1)}`}</Big>
            </View>
          )}
        </View>
      </Section>

      {(team.nfl_teams || team.touchdowns) && (
        <Section title="Where the points came from">
          {team.nfl_teams && (
            <>
              <Kicker>NFL teams</Kicker>
              {team.nfl_teams.top.map((x) => (
                <View key={x.team} style={styles.nflRow}>
                  <Text style={[kit.posLabel, styles.nflTeam]}>{x.team}</Text>
                  <Meter pct={((x.share ?? 0) / (team.nfl_teams!.top[0].share || 1)) * 100} lit={false} />
                  <View style={styles.numSm}>
                    <Mono>{`${x.share?.toFixed(1) ?? '—'}%`}</Mono>
                  </View>
                </View>
              ))}
            </>
          )}
          {team.touchdowns && (
            <View style={[kit.row, team.nfl_teams && kit.divider]}>
              <Big size={40}>{`${team.touchdowns.share.toFixed(1)}%`}</Big>
              <View style={kit.half}>
                <Body small>{`of the starters’ points came from touchdowns: ${team.touchdowns.touchdowns} of them.`}</Body>
              </View>
            </View>
          )}
        </Section>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  gap8: { gap: 8 },
  titleBlock: { gap: 6 },
  teamName: { fontFamily: ANTON, color: Elite.cream, fontSize: 44, lineHeight: 54 },
  hero: { padding: 18, gap: 12 },
  heroRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 16 },
  heroPos: { fontFamily: ANTON, fontSize: 96, lineHeight: 116, color: GREEN, textShadowColor: 'rgba(57,255,20,0.45)', textShadowRadius: 22 },
  heroSide: { flex: 1, paddingBottom: 8, gap: 2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  posRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 38 },
  posLabel: { width: 44 },
  posVal: { width: 60, alignItems: 'flex-end' },
  posRank: { width: 32, alignItems: 'flex-end' },
  lossRow: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: 'rgba(255,255,255,0.04)', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  wk: { fontFamily: ANTON, color: Elite.cream, fontSize: 18, width: 52 },
  shs: { padding: 18, flexDirection: 'row', alignItems: 'center', gap: 14 },
  shsBadge: { width: 56, height: 56, borderRadius: 16, borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
  shsName: { color: Elite.cream, fontSize: 17, fontWeight: '600' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  legendItem: { gap: 2, minWidth: 90 },
  playerRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 38 },
  playerMain: { gap: 5 },
  posSmall: { fontFamily: Fonts.mono, fontSize: 11, color: Elite.soft },
  num: { width: 54, alignItems: 'flex-end' },
  numSm: { width: 50, alignItems: 'flex-end' },
  right: { alignItems: 'flex-end' },
  nflRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  nflTeam: { width: 44 },
});
