import { router, type Href } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { Kicker, Panel } from '@/components/living/LivingCards';
import { Text } from '@/components/Text';
import { Colors, Fonts } from '@/constants/theme';
import type { PlayoffWorld, SpecGame } from '@/lib/bracketEngine';
import { usePlayoffLive, usePlayoffWorld } from '@/lib/queries';

// The playoffs on the home screen (2026-12-09), for everyone once the
// real bracket exists (backend generate_bracket_if_due seeds it at the
// last regular-season flip): this round's title-bracket games with
// running scores and each side's chance to advance (playoff_live.py),
// your own game if it's somewhere else, and the champion once crowned.
// Tapping it opens the whole bracket.

/** A game's name for people: the ladder's codes ("GmC1") read as the
 *  consolation round, and a game whose loser drops into the Toilet
 *  Bowl says so. */
function gameName(game: SpecGame, games: SpecGame[]): string {
  const m = /^GmC\d+(?: · (.+))?$/.exec(game.label);
  if (!m) return game.label;
  if (m[1]) return m[1];
  const toToilet = games.some((g) => g.toilet_bowl && g.sources.some((src) => src.kind === 'loser' && src.code === game.code));
  return toToilet ? 'Consolation · loser goes to the Toilet Bowl' : 'Consolation';
}

function weeksText(weeks: number[]): string {
  if (weeks.length === 0) return '';
  return weeks.length === 1 ? `Week ${weeks[0]}` : `Weeks ${weeks[0]}–${weeks[weeks.length - 1]}`;
}

function Side({
  seed,
  name,
  score,
  chance,
  leads,
  mine,
  out,
}: {
  seed: number | null;
  name: string;
  score: number | null;
  chance: number | null;
  leads: boolean;
  mine: boolean;
  out: boolean;
}) {
  return (
    <View style={styles.side}>
      <Text style={styles.seed}>{seed ?? ''}</Text>
      <Text style={[styles.name, leads && styles.lead, mine && styles.mine, out && styles.out]} numberOfLines={1}>
        {name}
        {mine ? ' (you)' : ''}
      </Text>
      {chance !== null && <Text style={styles.chance}>{`${Math.round(chance)}%`}</Text>}
      <Text style={[styles.score, leads && styles.lead]}>{score === null ? '–' : score.toFixed(1)}</Text>
    </View>
  );
}

function Game({ game, label, nameOf, myTeamId, chances }: { game: SpecGame; label: string; nameOf: (id: number | null) => string; myTeamId: number | null; chances: Record<string, number> }) {
  const a = game.score_a;
  const b = game.score_b;
  const decided = game.winner_team_id !== null;
  const started = (a ?? 0) + (b ?? 0) > 0;
  const aLeads = decided ? game.winner_team_id === game.team_a_id : started && (a ?? 0) > (b ?? 0);
  const bLeads = decided ? game.winner_team_id === game.team_b_id : started && (b ?? 0) > (a ?? 0);
  const ca = decided ? undefined : chances[game.code];
  return (
    <View style={styles.game} accessible accessibilityLabel={`${label}: ${nameOf(game.team_a_id)} ${a ?? 0}, ${nameOf(game.team_b_id)} ${b ?? 0}`}>
      <Text style={styles.label}>{decided ? `${label} · Final` : label}</Text>
      <Side seed={game.team_a_seed} name={nameOf(game.team_a_id)} score={started || decided ? a : null} chance={ca === undefined ? null : ca} leads={aLeads} mine={game.team_a_id === myTeamId} out={decided && !aLeads} />
      <Side seed={game.team_b_seed} name={nameOf(game.team_b_id)} score={started || decided ? b : null} chance={ca === undefined ? null : 100 - ca} leads={bLeads} mine={game.team_b_id === myTeamId} out={decided && !bLeads} />
    </View>
  );
}

/** Which title-bracket round is on now, and the games to show. */
function pick(world: PlayoffWorld, myTeamId: number | null) {
  const ready = (g: SpecGame) => g.team_a_id !== null && g.team_b_id !== null;
  const winners = world.games.filter((g) => g.bracket === 'winners' && ready(g));
  const open = winners.filter((g) => g.winner_team_id === null);
  const round = open.length ? Math.min(...open.map((g) => g.round)) : Math.max(...winners.map((g) => g.round));
  const title = world.games.find((g) => g.bracket === 'winners' && g.places?.[0] === 1) ?? null;
  const champion = title?.winner_team_id ?? null;
  const shown = winners.filter((g) => g.round === round).sort((x, y) => (x.places?.[0] ?? 0) - (y.places?.[0] ?? 0) || x.slot - y.slot);
  // Your game when it isn't already on the card: the latest one you're in.
  const yours =
    myTeamId === null || shown.some((g) => g.team_a_id === myTeamId || g.team_b_id === myTeamId)
      ? null
      : (world.games.filter((g) => ready(g) && (g.team_a_id === myTeamId || g.team_b_id === myTeamId)).sort((x, y) => y.round - x.round)[0] ?? null);
  return { round, shown, yours, champion, roundLabel: shown.some((g) => g.label === 'Championship') ? 'The final' : shown[0]?.label.replace(/ \d+$/, 's') ?? 'Playoffs' };
}

export function PlayoffBracketCard({ season, ownerId }: { season: number | null; ownerId: number | null }) {
  const world = usePlayoffWorld(season).data ?? null;
  const live = usePlayoffLive(season, world?.status === 'live').data ?? null;
  if (!world || world.status !== 'live' || world.games.length === 0) return null;

  const myTeamId = world.teams.find((t) => t.owner_id === ownerId)?.team_id ?? null;
  const nameOf = (id: number | null) => world.teams.find((t) => t.team_id === id)?.name ?? 'TBD';
  const { shown, yours, champion, roundLabel } = pick(world, myTeamId);
  if (shown.length === 0) return null;
  const chances = live?.games ?? {};
  const weeks = weeksText(shown[0].weeks);

  return (
    <Panel
      tint={Colors.accent}
      onPress={() => router.navigate({ pathname: '/league', params: { section: 'standings', view: 'playoffs' } } as unknown as Href)}
      label="Open the playoff bracket"
    >
      <View style={styles.head}>
        <Kicker color={Colors.accent}>{champion !== null ? `${world.season} champion` : `Playoffs · ${roundLabel}`}</Kicker>
        {champion === null && <Text style={styles.weeks}>{weeks}</Text>}
      </View>
      {champion !== null && (
        <Text style={[styles.champ, champion === myTeamId && styles.mine]}>{champion === myTeamId ? 'You won the title' : `${nameOf(champion)} won the title`}</Text>
      )}
      {shown.map((g) => (
        <Game key={g.code} game={g} label={gameName(g, world.games)} nameOf={nameOf} myTeamId={myTeamId} chances={chances} />
      ))}
      {yours && (
        <>
          <Text style={styles.yoursKicker}>Your game</Text>
          <Game game={yours} label={gameName(yours, world.games)} nameOf={nameOf} myTeamId={myTeamId} chances={chances} />
        </>
      )}
      <Text style={styles.more}>See the whole bracket ›</Text>
    </Panel>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  weeks: { color: Colors.textSecondary, fontSize: 12, fontFamily: Fonts.mono },
  champ: { color: Colors.text, fontSize: 20, fontWeight: '700' },
  game: { gap: 2, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.1)' },
  label: { color: Colors.textSecondary, fontSize: 11, fontFamily: Fonts.mono, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 2 },
  side: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 26 },
  seed: { width: 16, color: Colors.textSecondary, fontSize: 12, fontFamily: Fonts.mono, textAlign: 'right' },
  name: { flex: 1, color: Colors.text, fontSize: 15 },
  lead: { fontWeight: '700' },
  mine: { color: Colors.accent },
  out: { color: Colors.textSecondary },
  chance: { color: Colors.textSecondary, fontSize: 12, fontFamily: Fonts.mono },
  score: { minWidth: 52, textAlign: 'right', color: Colors.text, fontSize: 15, fontFamily: Fonts.mono },
  yoursKicker: { color: Colors.textSecondary, fontSize: 11, fontFamily: Fonts.mono, textTransform: 'uppercase', letterSpacing: 0.8, marginTop: 6 },
  more: { color: Colors.accent, fontSize: 13, fontWeight: '600', paddingTop: 4 },
});
