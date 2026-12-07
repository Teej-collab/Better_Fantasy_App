import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppRefreshControl } from '@/components/AppRefreshControl';
import { AwardsTab } from '@/components/analytics/AwardsTab';
import { BuildTab } from '@/components/analytics/BuildTab';
import { CareerTab } from '@/components/analytics/CareerTab';
import { Picker } from '@/components/analytics/kit';
import { LeagueTab } from '@/components/analytics/LeagueTab';
import { LineupsTab } from '@/components/analytics/LineupsTab';
import { LuckTab } from '@/components/analytics/LuckTab';
import { TeamTab } from '@/components/analytics/TeamTab';
import { Elite, EliteChips, EliteTitle } from '@/components/elite/Elite';
import { Text } from '@/components/Text';
import { LoadingState, MessageState } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { trackPageView } from '@/lib/analytics';
import { haptics } from '@/lib/haptics';
import { useMe, useSeasonAnalytics, useSeasons } from '@/lib/queries';

const TABS = [
  { key: 'team', label: 'Team' },
  { key: 'build', label: 'Build' },
  { key: 'league', label: 'League' },
  { key: 'lineups', label: 'Lineups' },
  { key: 'luck', label: 'Luck' },
  { key: 'awards', label: 'Awards' },
  { key: 'career', label: 'Career' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

// Season Analytics (2026-12-07): every team's season, league-wide, live
// all season — GET /seasons/{season}/analytics and /analytics/career.
// ?tab= picks a tab (a link from the League hub or an awards push).
export default function AnalyticsScreen() {
  const params = useLocalSearchParams<{ tab?: string; season?: string }>();
  const seasons = useSeasons().data ?? [];
  const me = useMe().data ?? null;
  const [season, setSeason] = useState<number | null>(params.season ? Number(params.season) : null);
  const shownSeason = season ?? seasons[0] ?? null;
  const [tab, setTab] = useState<TabKey>((TABS.find((t) => t.key === params.tab)?.key as TabKey) ?? 'team');
  const [teamId, setTeamId] = useState<number | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const q = useSeasonAnalytics(tab === 'career' ? null : shownSeason);
  useFocusEffect(useCallback(() => trackPageView(`/analytics/${tab}`), [tab]));

  const data = q.data ?? null;
  const myTeam = data?.teams.find((t) => t.owner_id === me?.owner_id) ?? null;
  const teams = data ? [...data.teams].sort((a, b) => (a.team_id === myTeam?.team_id ? -1 : b.team_id === myTeam?.team_id ? 1 : (a.ranks.points_for ?? 99) - (b.ranks.points_for ?? 99))) : [];
  const team = teams.find((t) => t.team_id === teamId) ?? myTeam ?? teams[0] ?? null;

  const openTeam = (id: number) => {
    setTeamId(id);
    setTab('team');
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  return (
    <ScrollView ref={scrollRef} style={styles.screen} contentContainerStyle={styles.content} contentInsetAdjustmentBehavior="automatic" refreshControl={<AppRefreshControl />}>
      <Stack.Screen options={{ title: 'Season Analytics' }} />
      <EliteTitle kicker={tab === 'career' ? 'Every season' : shownSeason ? `The ${shownSeason}` : null} title="Season Analytics" />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs} accessibilityRole="tablist">
        {TABS.map((t) => {
          const on = t.key === tab;
          return (
            <Pressable
              key={t.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              onPress={() => {
                haptics.select();
                setTab(t.key);
              }}
              style={[styles.tab, on && styles.tabOn]}>
              <Text style={[styles.tabText, on && styles.tabTextOn]}>{t.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {tab !== 'career' && seasons.length > 1 && <EliteChips seasons={seasons} active={shownSeason} onSelect={setSeason} />}

      {tab === 'career' ? (
        <CareerTab myOwnerId={me?.owner_id ?? null} />
      ) : q.isPending ? (
        <LoadingState />
      ) : !data ? (
        <MessageState message="Couldn’t load this season’s analytics." actionLabel="Try again" onAction={() => q.refetch()} />
      ) : !data.weeks.length ? (
        <MessageState message={`No finished weeks in ${shownSeason} yet. The analytics fill in as each week goes final.`} />
      ) : (
        <View style={styles.body}>
          {(tab === 'team' || tab === 'build') && team && (
            <Picker
              label="Pick any team"
              items={teams.map((t) => ({ key: t.team_id, label: t.owner_name ?? t.team_name }))}
              value={team.team_id}
              onChange={setTeamId}
            />
          )}
          {tab === 'team' && team && <TeamTab data={data} team={team} isMe={team.team_id === myTeam?.team_id} />}
          {tab === 'build' && team && <BuildTab data={data} team={team} isMe={team.team_id === myTeam?.team_id} />}
          {tab === 'league' && <LeagueTab data={data} myTeamId={myTeam?.team_id ?? null} onOpenTeam={openTeam} />}
          {tab === 'lineups' && <LineupsTab data={data} myTeamId={myTeam?.team_id ?? null} />}
          {tab === 'luck' && <LuckTab data={data} myTeamId={myTeam?.team_id ?? null} />}
          {tab === 'awards' && <AwardsTab data={data} myTeamId={myTeam?.team_id ?? null} />}
          <Text style={styles.footnote}>{`Regular season, weeks ${data.weeks[0]}–${data.weeks.at(-1)}. Updates as each week goes final.`}</Text>
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: Spacing.lg, paddingBottom: Spacing.xl * 2, gap: Spacing.lg },
  body: { gap: Spacing.lg },
  tabs: { gap: 4, padding: 4, borderRadius: 999, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', backgroundColor: 'rgba(255,255,255,0.04)' },
  tab: { minHeight: 40, paddingHorizontal: 14, borderRadius: 999, justifyContent: 'center' },
  tabOn: { backgroundColor: '#ffffff' },
  tabText: { color: Elite.soft, fontSize: 13, fontWeight: '600' },
  tabTextOn: { color: '#0d1016' },
  footnote: { color: Elite.faint, fontSize: 11, textAlign: 'center' },
});

