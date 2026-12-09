import { StyleSheet, View } from 'react-native';

import { ANTON, Elite, EliteCard } from '@/components/elite/Elite';
import { Text } from '@/components/Text';
import type { SeasonAnalytics } from '@/lib/analyticsTypes';

import { Body, GREEN, Kicker } from './kit';

// The awards that read as a win; the rest are roasts.
const GOOD = new Set(['Lineup Genius', 'Horseshoe', 'Trust the Gut', 'Waiver Hawk', 'Draft King', 'Steal of the Draft', 'Trade Shark', 'Steady Eddie']);

// The season's awards from the numbers (canvas artboard "Season
// awards"): "so far" all season, the record once the regular season
// is done. Since 2026-12-09 they live on the Trophy Wall (app/awards)
// under the season's own awards; `bare` drops this tab's big title.
export function AwardsTab({ data, myTeamId, bare = false }: { data: SeasonAnalytics; myTeamId: number | null; bare?: boolean }) {
  const owner = (id: number) => data.teams.find((t) => t.team_id === id)?.owner_name ?? null;
  const [hero, ...rest] = data.highlights;
  if (!hero) return <Body>No awards yet: they start after the first finished week.</Body>;
  return (
    <View style={styles.stack}>
      {bare ? (
        <View style={styles.bareHead}>
          <Kicker lit>{`From the numbers · ${data.season_complete ? 'final' : 'so far'}`}</Kicker>
          <Body small>Stat awards from Season Analytics{data.season_complete ? '' : '. They lock in after the regular season'}.</Body>
        </View>
      ) : (
        <View style={styles.head}>
          <Kicker lit>{data.season_complete ? 'Final · regular season' : 'So far · locks in after the regular season'}</Kicker>
          <Text style={styles.title} accessibilityRole="header">{`THE ${data.season}\nAWARDS`}</Text>
          <Body small>Every award comes straight from the numbers.</Body>
        </View>
      )}
      <EliteCard tone="green" style={styles.hero}>
        <Kicker lit>{hero.title}</Kicker>
        <Text style={[styles.owner, styles.heroOwner, hero.team_id === myTeamId && { color: GREEN }]}>{owner(hero.team_id) ?? hero.team_name}</Text>
        <Body small>{hero.team_name}</Body>
        <Body>{hero.line}</Body>
      </EliteCard>
      <View style={styles.grid}>
        {rest.map((h) => {
          const good = GOOD.has(h.title);
          return (
            <View key={h.title} style={[styles.award, good && styles.awardGood]}>
              <Kicker lit={good}>{h.title}</Kicker>
              <Text style={[styles.owner, h.team_id === myTeamId && { color: GREEN }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
                {owner(h.team_id) ?? h.team_name}
              </Text>
              <Body small>{h.line}</Body>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  head: { alignItems: 'center', gap: 8, paddingTop: 8 },
  bareHead: { gap: 6, paddingTop: 8 },
  title: { fontFamily: ANTON, fontSize: 56, lineHeight: 68, color: Elite.cream, textAlign: 'center' },
  hero: { padding: 18, gap: 6 },
  heroOwner: { fontSize: 42, lineHeight: 52 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  award: { flexBasis: '47%', flexGrow: 1, padding: 14, gap: 6, borderRadius: 18, backgroundColor: Elite.card, borderWidth: 1, borderColor: Elite.line },
  awardGood: { borderColor: 'rgba(57,255,20,0.3)' },
  owner: { fontFamily: ANTON, fontSize: 28, lineHeight: 35, color: Elite.cream },
});
