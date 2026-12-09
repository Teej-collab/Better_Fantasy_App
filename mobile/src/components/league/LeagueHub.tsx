import { useQuery } from '@tanstack/react-query';
import type { PlayoffWorld } from '@/lib/bracketEngine';
import { router, type Href } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { Card } from '@/components/ui';
import { Text } from '@/components/Text';
import { Spacing } from '@/constants/theme';
import { ordinal } from '@/lib/bracketEngine';
import { haptics } from '@/lib/haptics';
import { trackTap } from '@/lib/analytics';
import { api } from '@/lib/api';
import { useLeagueActivity, useMe, useMyWeek, usePlayoffLive, usePlayoffWorld, usePowerRankingsTrend, useRivalries, useSchedule, useScoringCatalog, useStandings } from '@/lib/queries';
import { scoringSummary } from '@/lib/scoringDisplay';
import type { LeagueActivityItem } from '@/lib/types';

// The League tab's front page (2026-10-22, League page mockup C): every
// section as a card showing your own line from it, so nothing hides in
// a scrolling chip row. Tapping a card opens that section.
//
// 2026-12-09 cleanup, 11 cards to 7: Teams folded into Power Rankings,
// Scoring into Rules, Standings lost its Scoreboard (Schedule is the
// scoreboard now), Analytics' awards moved to the Trophy Wall, and
// Survivor (NFL-wide, not this league) is a slim row at the bottom.
// Only the two cards about right now are full width, and Standings
// changes with the season: your place, then your playoff game.

export type HubSection = 'standings' | 'schedule' | 'powerRankings' | 'rivalries' | 'rules' | 'history' | 'activity';

const COLORS = {
  standings: '#4ade80',
  schedule: '#818cf8',
  power: '#facc15',
  rivalries: '#ff8a3d',
  activity: '#4cc3ff',
  rules: '#9aa3b2',
  history: '#f472b6',
  survivor: '#39ff14',
  analytics: '#39ff14',
};

function describeMove(item: LeagueActivityItem): { title: string; detail: string } {
  if (item.kind === 'trade') {
    return { title: `${item.proposing_owner_name} ↔ ${item.receiving_owner_name}`, detail: 'Latest trade' };
  }
  const who = item.owner_name;
  if (item.added_player_name) return { title: `${who} added ${item.added_player_name}`, detail: item.source === 'waiver' ? 'Off waivers' : 'Latest pickup' };
  if (item.dropped_player_name) return { title: `${who} dropped ${item.dropped_player_name}`, detail: 'Latest drop' };
  return { title: who, detail: 'Latest move' };
}

/** Your line from the real bracket once it exists: your game this round,
 *  or the champion once there is one. */
function playoffLine(world: PlayoffWorld | null, ownerId: number | null, chances: Record<string, number>): { title: string; detail: string } | null {
  if (!world || world.status !== 'live') return null;
  const nameOf = (id: number | null) => world.teams.find((t) => t.team_id === id)?.name ?? 'TBD';
  const myTeamId = world.teams.find((t) => t.owner_id === ownerId)?.team_id ?? null;
  const title = world.games.find((g) => g.bracket === 'winners' && g.places?.[0] === 1);
  if (title?.winner_team_id != null) {
    return { title: title.winner_team_id === myTeamId ? 'You won the title' : `${nameOf(title.winner_team_id)} won it all`, detail: 'The final bracket and standings' };
  }
  const mine = world.games
    .filter((g) => myTeamId !== null && (g.team_a_id === myTeamId || g.team_b_id === myTeamId))
    .sort((a, b) => b.round - a.round)[0];
  if (!mine) return { title: 'The playoffs are on', detail: 'The bracket, Your Path and What-If' };
  const meA = mine.team_a_id === myTeamId;
  const opp = nameOf(meA ? mine.team_b_id : mine.team_a_id);
  const label = /^GmC/.test(mine.label) ? 'Consolation' : mine.label.replace(/ \d+$/, '');
  const my = meA ? mine.score_a : mine.score_b;
  const their = meA ? mine.score_b : mine.score_a;
  if (mine.winner_team_id !== null) {
    return { title: `${label}: ${mine.winner_team_id === myTeamId ? 'won' : 'lost'} vs ${opp}`, detail: 'Waiting on the next round · the bracket' };
  }
  const ca = chances[mine.code];
  const chance = ca === undefined ? null : Math.round(meA ? ca : 100 - ca);
  const started = (my ?? 0) + (their ?? 0) > 0;
  const weeks = mine.weeks.length > 1 ? `Weeks ${mine.weeks[0]}–${mine.weeks[mine.weeks.length - 1]}` : `Week ${mine.weeks[0]}`;
  return {
    title: `${label} vs ${opp}`,
    detail: started ? `${(my ?? 0).toFixed(1)}–${(their ?? 0).toFixed(1)}${chance !== null ? ` · ${chance}% to advance` : ''}` : `${weeks} · the bracket, Your Path and What-If`,
  };
}

function HubCard({
  label,
  color,
  title,
  detail,
  onPress,
  wide,
}: {
  label: string;
  color: string;
  title: string | null;
  detail: string;
  onPress: () => void;
  wide?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}${title ? `, ${title}` : ''}. ${detail}`}
      onPress={() => {
        haptics.select();
        trackTap(`league_hub.${label.toLowerCase()}`);
        onPress();
      }}
      style={({ pressed }) => [wide ? styles.wide : styles.half, pressed && styles.pressed]}>
      <Card color={wide ? color : undefined} style={[styles.card, wide && styles.cardWide]} outerStyle={styles.fill}>
        <Text style={[styles.label, { color }]}>{label}</Text>
        {title ? (
          <Text style={wide ? styles.titleWide : styles.title} numberOfLines={2}>
            {title}
          </Text>
        ) : null}
        <Text style={styles.detail} numberOfLines={2}>
          {detail}
        </Text>
      </Card>
    </Pressable>
  );
}

export function LeagueHub({ season, onOpen }: { season: number | null; onOpen: (section: HubSection) => void }) {
  const myWeek = useMyWeek().data ?? null;
  const me = useMe().data ?? null;
  const teamId = myWeek?.team_id ?? null;
  const ownerId = me?.owner_id ?? null;
  const standings = useStandings(season).data?.standings ?? [];
  const trend = usePowerRankingsTrend(season).data ?? [];
  const rivalries = useRivalries().data ?? [];
  const activity = useLeagueActivity(season, 1).data ?? [];
  const scoring = useScoringCatalog().data;

  const myIndex = standings.findIndex((r) => r.team_id === teamId);
  const mine = myIndex >= 0 ? standings[myIndex] : null;
  const place = mine ? (mine.final_rank ?? myIndex + 1) : null;
  const record = mine ? `${mine.wins}-${mine.losses}${mine.ties ? `-${mine.ties}` : ''}` : null;

  const myTrend = trend.find((t) => t.team_id === teamId);
  const weeks = myTrend?.weeks ?? [];
  const nowRank = weeks.at(-1)?.power_rank ?? null;
  const prevRank = weeks.at(-2)?.power_rank ?? null;
  const moved =
    nowRank === null || prevRank === null
      ? 'Power rankings'
      : nowRank < prevRank
        ? `Up ${prevRank - nowRank} from last week`
        : nowRank > prevRank
          ? `Down ${nowRank - prevRank} from last week`
          : 'Same as last week';

  // Your biggest rivalry leads (the website's hub endpoint does the same).
  const TIER: Record<string, number> = { Legendary: 0, Historic: 1, Developing: 2 };
  const myRivalries = (ownerId === null ? [] : rivalries.filter((r) => r.owner_a_id === ownerId || r.owner_b_id === ownerId)).sort(
    (a, b) => (TIER[a.tier ?? ''] ?? 9) - (TIER[b.tier ?? ''] ?? 9),
  );
  const rival = myRivalries[0] ?? null;
  const rivalName = rival ? (rival.owner_a_id === ownerId ? rival.owner_b_name : rival.owner_a_name) : null;
  const series = rival
    ? (() => {
        const mineWins = rival.owner_a_id === ownerId ? rival.all_time_wins_a : rival.all_time_wins_b;
        const theirWins = rival.owner_a_id === ownerId ? rival.all_time_wins_b : rival.all_time_wins_a;
        const lead = mineWins > theirWins ? 'You lead' : mineWins < theirWins ? 'They lead' : 'Tied';
        const more = myRivalries.length > 1 ? ` · +${myRivalries.length - 1} more` : '';
        return `${lead} ${Math.max(mineWins, theirWins)}-${Math.min(mineWins, theirWins)}${more}`;
      })()
    : 'Every rivalry in the league';

  const latest = activity[0] ? describeMove(activity[0]) : null;
  // Schedule: this week's (or the next) game.
  const schedule = useSchedule(season).data;
  const nextWeek = schedule?.weeks.find((w) => w.status !== 'final' && w.matchups.some((m) => m.home.owner_id === ownerId || m.away.owner_id === ownerId));
  const nextGame = nextWeek?.matchups.find((m) => m.home.owner_id === ownerId || m.away.owner_id === ownerId);
  const nextOpponent = nextGame ? (nextGame.home.owner_id === ownerId ? nextGame.away : nextGame.home) : null;
  const survivor = useQuery({ queryKey: ['survivor-pools'], queryFn: api.survivorPools, staleTime: 60_000 }).data;
  const myEntries = survivor?.pools.flatMap((p) => p.mine) ?? [];
  const needing = myEntries.filter((m) => m.needs_pick).length;
  const aliveIn = survivor?.pools.filter((p) => p.mine.some((m) => m.alive)).length ?? 0;
  const survivorLine = needing ? `${needing} pick${needing === 1 ? '' : 's'} needed` : aliveIn ? `Alive in ${aliveIn} pool${aliveIn === 1 ? '' : 's'}` : 'Pick one NFL team a week';

  // Standings follows the season: your place, then your playoff game.
  const world = usePlayoffWorld(season).data ?? null;
  const live = usePlayoffLive(season, world?.status === 'live').data ?? null;
  const playoffs = playoffLine(world, ownerId, live?.games ?? {});

  return (
    <View style={styles.grid}>
      <HubCard
        wide
        label={playoffs ? 'Playoffs' : 'Standings'}
        color={COLORS.standings}
        title={playoffs?.title ?? (place ? `${ordinal(place)} · ${record}` : null)}
        detail={playoffs?.detail ?? 'The table, playoff picture and What-If'}
        onPress={() =>
          playoffs
            ? router.navigate({ pathname: '/league', params: { section: 'standings', view: 'playoffs' } } as unknown as Href)
            : onOpen('standings')
        }
      />
      <HubCard
        wide
        label="Schedule & Scores"
        color={COLORS.schedule}
        title={nextWeek && nextOpponent ? `Week ${nextWeek.week} · vs ${nextOpponent.owner_name ?? nextOpponent.team_name}` : null}
        detail={nextWeek?.status === 'live' ? 'Live scores and win chances for every game' : "Every week's games, live on game day"}
        onPress={() => onOpen('schedule')}
      />
      <HubCard label="Power Rankings" color={COLORS.power} title={nowRank ? `#${nowRank}` : null} detail={`${moved} · every team`} onPress={() => onOpen('powerRankings')} />
      <HubCard label="Rivalries" color={COLORS.rivalries} title={rivalName} detail={series} onPress={() => onOpen('rivalries')} />
      <HubCard label="Activity" color={COLORS.activity} title={latest?.title ?? null} detail={latest?.detail ?? 'Trades, pickups and polls'} onPress={() => onOpen('activity')} />
      <HubCard label="Analytics" color={COLORS.analytics} title="Who carried who" detail="Positions, lineups, luck, draft, career" onPress={() => router.push('/analytics' as Href)} />
      <HubCard label="History" color={COLORS.history} title={null} detail="Recaps, the Trophy Wall, cards, draft grades" onPress={() => onOpen('history')} />
      <HubCard
        label="Rules & Scoring"
        color={COLORS.rules}
        title={scoring ? (scoringSummary(scoring)[0] ?? null) : null}
        detail="The rulebook and every stat's value"
        onPress={() => onOpen('rules')}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Survivor pools. ${survivorLine}`}
        onPress={() => {
          haptics.select();
          trackTap('league_hub.survivor');
          router.push('/survivor' as Href);
        }}
        style={({ pressed }) => [styles.slim, pressed && styles.pressed]}>
        <Text style={[styles.label, { color: COLORS.survivor }]}>Survivor</Text>
        <Text style={styles.slimText} numberOfLines={1}>
          {survivorLine}
        </Text>
        <Text style={styles.slimArrow}>›</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: Spacing.md },
  wide: { width: '100%' },
  half: { width: '48.5%' },
  pressed: { opacity: 0.75, transform: [{ scale: 0.985 }] },
  fill: { flex: 1 },
  card: { flex: 1, gap: Spacing.sm, minHeight: 112, justifyContent: 'space-between' },
  cardWide: { minHeight: 132 },
  label: { fontSize: 11, fontWeight: '800', letterSpacing: 1.5, textTransform: 'uppercase' },
  titleWide: { fontSize: 28, fontWeight: '800' },
  title: { fontSize: 18, fontWeight: '800' },
  detail: { color: 'rgba(255,255,255,0.6)', fontSize: 13 },
  slim: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    paddingHorizontal: Spacing.lg,
    paddingVertical: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  slimText: { flex: 1, color: 'rgba(255,255,255,0.75)', fontSize: 14 },
  slimArrow: { color: 'rgba(255,255,255,0.5)', fontSize: 20 },
});
