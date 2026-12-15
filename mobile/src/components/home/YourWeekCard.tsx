import { Image } from 'expo-image';
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { openTeam } from '@/components/league/LeagueUI';
import { NeonPanel } from '@/components/NeonPanel';
import { ObYourWeek } from '@/components/ob/ObYourWeek';
import { Display, Text } from '@/components/Text';
import { TeamAvatar } from '@/components/ui';
import { Colors, Fonts, OwnersBox, Radius, Spacing } from '@/constants/theme';
import { gameView, halftimeLine } from '@/lib/playoffGame';
import { seasonalEmblem } from '@/lib/seasonal';
import type { MatchupContextSide, YourWeek } from '@/lib/types';

// Port of the web's YourWeekCard (frontend/src/components/
// YourWeekCard.tsx): league emblem and week, both scores with live
// projections, the win-probability bar, then each side's rank, owner,
// record with streak, and starters yet to play / in play.
// `final` (the living home, once a matchup is decided): the card says
// it's your final and makes the winner unmistakable — a result banner,
// a green or red ring, a W/L on each score and the loser's score dimmed.
type YourWeekProps = {
  myWeek: YourWeek;
  isGameDay: boolean;
  leagueName: string | null;
  color: string;
  colors?: string[] | null;
  final?: boolean;
  // Your side of the matchup, for the Owners Box card's final facts and touchdowns.
  me?: MatchupContextSide | null;
  them?: MatchupContextSide | null;
};

export function YourWeekCard(props: YourWeekProps) {
  if (OwnersBox) {
    return (
      <ObYourWeek
        myWeek={props.myWeek}
        isGameDay={props.isGameDay}
        leagueName={props.leagueName}
        final={props.final}
        me={props.me}
        them={props.them}
        color={props.colors?.[0] ?? props.color}
      />
    );
  }
  return <YourWeekClassic {...props} />;
}

function YourWeekClassic(props: YourWeekProps) {
  const { myWeek } = props;
  const m = myWeek.matchup!;
  const isLive = m.started && props.isGameDay && !props.final;
  // A playoff game spanning weeks shows the combined score and the
  // game's projection and chance (lib/playoffGame.ts); a finished week
  // that isn't its last is halftime, not a result.
  const g = gameView(m);
  const winning = g.myScore !== null && g.oppScore !== null && g.myScore >= g.oppScore;
  const margin = Math.abs((g.myScore ?? 0) - (g.oppScore ?? 0));
  const halftime = props.final && g.halftime;
  const tie = props.final && g.myScore === g.oppScore;
  const result = !props.final || halftime ? null : tie ? 'tie' : winning ? 'win' : 'loss';
  const resultColor = result === 'win' ? Colors.win : result === 'loss' ? Colors.loss : Colors.textSecondary;
  // The scores are bare numbers on screen; say whose is whose.
  const pts = (n: number | null) => `${(n ?? 0).toFixed(1)} points`;
  const scoreLabel = `${g.roundLabel ? `${g.roundLabel}, combined score. ` : ''}${myWeek.team_name} ${pts(g.myScore)}, projected ${g.myProjected.toFixed(1)}. ${m.opponent_team_name} ${pts(g.oppScore)}, projected ${g.oppProjected.toFixed(1)}.${m.win_probability !== null ? ` ${Math.round(m.win_probability)}% chance to ${g.game ? 'advance' : 'win'}.` : ''} ${m.my_yet_to_play} of your starters yet to play, ${m.my_in_play} playing now.`;
  const open = () => router.push({ pathname: '/matchup/[id]', params: { id: String(m.matchup_id) } });

  return (
    <NeonPanel ring={isLive ? Colors.live : result ? resultColor : (props.colors ?? props.color)} contentStyle={styles.card}>
      {/* The pills sit under the league name, not beside it: beside a
          Live pill and "Playoffs · Week 14" the name broke mid-word
          ("WEEKEN / D LEA…", 2026-12-13). */}
      <View style={styles.header}>
        {/* October's spider-web emblem and the like (lib/seasonal.ts). */}
        <Image source={seasonalEmblem()} style={styles.emblem} contentFit="contain" />
        <View style={styles.headerText}>
          <Display style={styles.league} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
            {props.leagueName ?? 'Your Week'}
          </Display>
          <View style={styles.pills}>
            {isLive && (
              <View style={styles.livePill}>
                <View style={styles.liveDot} />
                <Text style={styles.liveText}>Live</Text>
              </View>
            )}
            {myWeek.week !== null && (
              <View style={styles.weekPill}>
                <Text style={styles.weekText} numberOfLines={1}>
                  {g.roundLabel ?? `${m.is_playoff ? 'Playoffs · ' : ''}Week ${myWeek.week}`}
                  {result ? ' · Final' : halftime ? ' · Halftime' : ''}
                </Text>
              </View>
            )}
          </View>
        </View>
      </View>

      {halftime && (
        <View style={[styles.resultBanner, { backgroundColor: 'rgba(255,255,255,0.06)', borderColor: 'rgba(255,255,255,0.2)' }]}>
          <Text style={[styles.resultKicker, { color: Colors.textSecondary }]}>Halftime · {g.game!.legs - (g.game!.leg ?? 0) === 1 ? 'one week to go' : `${g.game!.legs - (g.game!.leg ?? 0)} weeks to go`}</Text>
          <Text style={styles.resultText}>{halftimeLine(g.myScore ?? 0, g.oppScore ?? 0, m.opponent_owner_name ?? m.opponent_team_name)}</Text>
        </View>
      )}

      {result && (
        <View style={[styles.resultBanner, { backgroundColor: `${resultColor}24`, borderColor: `${resultColor}66` }]}>
          <Text style={[styles.resultKicker, { color: resultColor }]}>Your final</Text>
          <Text style={[styles.resultText, { color: resultColor }]}>
            {result === 'win'
              ? `You beat ${m.opponent_owner_name ?? m.opponent_team_name} by ${margin.toFixed(1)}`
              : result === 'loss'
                ? `${m.opponent_owner_name ?? m.opponent_team_name} beat you by ${margin.toFixed(1)}`
                : 'A dead-even tie'}
          </Text>
        </View>
      )}

      <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={scoreLabel} accessibilityHint="Opens the matchup" style={({ pressed }) => pressed && styles.pressed}>
        <View style={styles.dotted} />
        <View style={styles.scores}>
          {/* Avatars show the owner's initials when there's no logo. */}
          <ScoreBlock
            name={m.my_owner_name ?? myWeek.team_name}
            logoUrl={m.my_logo_url}
            score={g.myScore}
            projected={g.myProjected}
            lead={winning}
            outcome={result === 'win' ? 'W' : result === 'loss' ? 'L' : result === 'tie' ? 'T' : undefined}
          />
          <ScoreBlock
            name={m.opponent_owner_name ?? m.opponent_team_name}
            logoUrl={m.opponent_logo_url}
            score={g.oppScore}
            projected={g.oppProjected}
            lead={!winning}
            outcome={result === 'win' ? 'L' : result === 'loss' ? 'W' : result === 'tie' ? 'T' : undefined}
            right
          />
        </View>

        {g.weekLine && <Text style={styles.weekLine}>{g.weekLine}</Text>}

        {m.win_probability !== null && (
          <WinProbabilityBar left={m.win_probability} right={Math.round((100 - m.win_probability) * 10) / 10} />
        )}

        <View style={styles.dotted} />
        <View style={styles.infoRow}>
          <TeamInfo
            name={myWeek.team_name}
            powerRank={myWeek.power_rank}
            ownerName={m.my_owner_name}
            record={m.record}
            streak={m.my_result_streak}
            yetToPlay={m.my_yet_to_play}
            inPlay={m.my_in_play}
          />
          <TeamInfo
            name={m.opponent_team_name}
            powerRank={m.opponent_power_rank}
            ownerName={m.opponent_owner_name}
            record={m.opponent_record}
            streak={m.opponent_result_streak}
            yetToPlay={m.opponent_yet_to_play}
            inPlay={m.opponent_in_play}
            right
          />
        </View>
      </Pressable>

      <View style={styles.links}>
        <Pressable onPress={open} hitSlop={8}>
          <Text style={[styles.link, { color: props.color }]}>View full matchup →</Text>
        </Pressable>
        <Pressable onPress={() => openTeam(m.opponent_team_id, myWeek.week)} hitSlop={8}>
          <Text style={styles.subtleLink}>Their roster →</Text>
        </Pressable>
        <Pressable onPress={() => router.navigate('/team')} hitSlop={8}>
          <Text style={styles.subtleLink}>My lineup →</Text>
        </Pressable>
      </View>
    </NeonPanel>
  );
}

function ScoreBlock(props: {
  name: string;
  logoUrl: string | null;
  score: number | null;
  projected: number;
  lead: boolean;
  right?: boolean;
  // A decided matchup: W / L / T next to the score, the winner's in green.
  outcome?: 'W' | 'L' | 'T';
}) {
  const won = props.outcome === 'W';
  const lost = props.outcome === 'L';
  return (
    <View style={[styles.scoreBlock, props.right && styles.reverse]}>
      <TeamAvatar name={props.name} logoUrl={props.logoUrl} size={56} />
      <View style={[props.right ? styles.alignEnd : styles.alignStart, styles.shrink]}>
        <View style={[styles.scoreLine, props.right && styles.reverse]}>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.6}
            maxFontSizeMultiplier={1.1}
            style={[styles.score, !props.lead && styles.scoreTrailing, won && { color: Colors.win }, lost && styles.scoreLost]}>
            {props.score !== null ? props.score.toFixed(1) : '0.0'}
          </Text>
          {props.outcome && (
            <View style={[styles.outcome, { backgroundColor: won ? Colors.win : lost ? 'rgba(248,113,113,0.2)' : 'rgba(255,255,255,0.15)' }]}>
              <Text style={[styles.outcomeText, { color: won ? '#0b0e13' : lost ? Colors.loss : Colors.text }]}>{props.outcome}</Text>
            </View>
          )}
        </View>
        <Text style={styles.projected} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
          {props.projected.toFixed(2)}
        </Text>
      </View>
    </View>
  );
}

// Same layout as the web's WinProbabilityBar: left %, two bars filling
// toward the middle, right %. Probabilities are 0–100.
export function WinProbabilityBar({ left, right }: { left: number; right: number }) {
  return (
    <View style={styles.winRow}>
      <Text style={styles.winPct} numberOfLines={1} maxFontSizeMultiplier={1.15}>
        {Math.round(left)}%
      </Text>
      <View style={styles.winTrack}>
        <View style={[styles.winFill, { width: `${left}%` }]} />
      </View>
      <View style={styles.winGap} />
      <View style={[styles.winTrack, styles.winTrackRight]}>
        <View style={[styles.winFill, { width: `${right}%` }]} />
      </View>
      <Text style={[styles.winPct, styles.textRight]} numberOfLines={1} maxFontSizeMultiplier={1.15}>
        {Math.round(right)}%
      </Text>
    </View>
  );
}

// "W2" green, "L1" red — the web's RecordWithStreak.
export function RecordWithStreak({ record, streak }: { record: string | null; streak: string | null }) {
  if (!record) return null;
  const color = streak?.startsWith('W') ? Colors.win : streak?.startsWith('L') ? Colors.loss : undefined;
  return (
    <Text style={styles.muted}>
      {record}
      {streak && <Text style={color ? { color } : undefined}> ({streak})</Text>}
    </Text>
  );
}

export function RankBadge({ rank }: { rank: number | null | undefined }) {
  if (!rank) return null;
  return (
    <View style={styles.rankBadge}>
      <Text style={styles.rankText}>#{rank}</Text>
    </View>
  );
}

function TeamInfo(props: {
  name: string;
  powerRank: number | null;
  ownerName: string | null;
  record: string | null;
  streak: string | null;
  yetToPlay: number;
  inPlay: number;
  right?: boolean;
}) {
  return (
    <View style={[styles.teamInfo, props.right ? styles.alignEnd : styles.alignStart]}>
      <View style={[styles.nameLine, props.right && styles.reverse]}>
        <Text style={[styles.teamName, props.right && styles.textRight]} numberOfLines={2}>
          {props.name}
        </Text>
        <RankBadge rank={props.powerRank} />
      </View>
      <Text style={[styles.muted, props.right && styles.textRight]}>
        {props.ownerName}
        {props.ownerName && props.record ? ' • ' : ''}
        <RecordWithStreak record={props.record} streak={props.streak} />
      </Text>
      <Text style={[styles.muted, props.right && styles.textRight]}>
        Yet to Play <Text style={styles.count}>({props.yetToPlay})</Text> | In Play{' '}
        <Text style={styles.count}>({props.inPlay})</Text>
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: Spacing.lg, backgroundColor: '#0f1318' },
  header: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  headerText: { flex: 1, minWidth: 0, gap: 6 },
  pills: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, flexWrap: 'wrap' },
  emblem: { width: 36, height: 36 },
  league: { fontSize: 18, fontFamily: Fonts.displayBold },
  weekLine: { color: 'rgba(255,255,255,0.5)', fontSize: 13, textAlign: 'center', marginTop: Spacing.sm, fontVariant: ['tabular-nums'] },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(239,68,68,0.15)',
    borderRadius: Radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.live },
  liveText: { color: '#f87171', fontSize: 12, fontWeight: '700', textTransform: 'uppercase' },
  weekPill: { backgroundColor: 'rgba(255,255,255,0.1)', borderRadius: Radius.pill, paddingHorizontal: 12, paddingVertical: 4 },
  weekText: { color: 'rgba(255,255,255,0.7)', fontSize: 14, fontWeight: '600' },
  pressed: { opacity: 0.85 },
  dotted: { borderTopWidth: 1, borderStyle: 'dotted', borderColor: 'rgba(255,255,255,0.2)', marginVertical: Spacing.md },
  scores: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.md },
  // Each side owns half the row, so a big score shrinks to fit its half
  // (adjustsFontSizeToFit needs a bounded width) instead of running into
  // the other one: a phone with Larger Text on overlapped them (2026-10-28).
  scoreBlock: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  reverse: { flexDirection: 'row-reverse' },
  alignStart: { alignItems: 'flex-start' },
  alignEnd: { alignItems: 'flex-end' },
  score: { flexShrink: 1, fontFamily: Fonts.monoBold, fontSize: 30, color: '#fff', fontVariant: ['tabular-nums'] },
  scoreTrailing: { color: 'rgba(255,255,255,0.7)' },
  scoreLost: { color: 'rgba(255,255,255,0.4)' },
  scoreLine: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  shrink: { flex: 1, minWidth: 0 },
  outcome: { flexShrink: 0, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  outcomeText: { fontSize: 13, fontWeight: '800' },
  resultBanner: { borderWidth: 1, borderRadius: Radius.md, paddingHorizontal: 14, paddingVertical: 10, gap: 2, marginTop: -Spacing.sm },
  resultKicker: { fontSize: 11, fontWeight: '700', letterSpacing: 1.3, textTransform: 'uppercase' },
  resultText: { fontSize: 18, fontWeight: '800' },
  projected: { color: 'rgba(255,255,255,0.5)', fontSize: 14, marginTop: 4, fontVariant: ['tabular-nums'] },
  winRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.lg },
  winPct: { minWidth: 40, color: Colors.text, fontSize: 14, fontVariant: ['tabular-nums'] },
  winTrack: { flex: 1, height: 8, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.1)', overflow: 'hidden' },
  winTrackRight: { alignItems: 'flex-end' },
  winFill: { height: 8, borderRadius: 4, backgroundColor: Colors.accent },
  winGap: { width: 8 },
  textRight: { textAlign: 'right' },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.md },
  teamInfo: { flex: 1, gap: 2 },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  teamName: { color: 'rgba(255,255,255,0.8)', fontSize: 16, fontWeight: '600', flexShrink: 1 },
  muted: { color: 'rgba(255,255,255,0.5)', fontSize: 14 },
  count: { color: 'rgba(255,255,255,0.7)', fontWeight: '600' },
  rankBadge: { backgroundColor: 'rgba(255,255,255,0.1)', borderRadius: Radius.pill, paddingHorizontal: 6, paddingVertical: 1 },
  rankText: { color: 'rgba(255,255,255,0.6)', fontSize: 10, fontWeight: '600' },
  links: { flexDirection: 'row', flexWrap: 'wrap', rowGap: Spacing.sm, columnGap: Spacing.lg },
  link: { fontSize: 14 },
  subtleLink: { color: 'rgba(255,255,255,0.5)', fontSize: 14 },
});
