import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ANTON, Elite, EliteCard } from '@/components/elite/Elite';
import { Text } from '@/components/Text';
import { LoadingState } from '@/components/ui';
import { useCareerAnalytics } from '@/lib/queries';

import { Big, Body, Chip, Diverging, GREEN, Kicker, kit, Mono, ordinal, Picker, record, Section, signed, Sub } from './kit';

// Every manager across every season the league has (canvas artboard
// "Career"): record, all-play, lineup IQ, luck, what usually carried
// them, season by season, and head-to-head against everyone.
export function CareerTab({ myOwnerId }: { myOwnerId: number | null }) {
  const q = useCareerAnalytics();
  const managers = q.data?.managers ?? [];
  const [picked, setPicked] = useState<number | null>(null);
  if (q.isPending) return <LoadingState />;
  if (!managers.length) return <Body>No finished seasons yet.</Body>;
  const latest = Math.max(...managers.flatMap((m) => m.seasons.map((s) => s.season)));
  const current = managers.filter((m) => m.seasons.some((s) => s.season === latest));
  const former = managers.filter((m) => !m.seasons.some((s) => s.season === latest));
  const ordered = [...current, ...former];
  const ownerId = picked ?? (ordered.some((m) => m.owner_id === myOwnerId) ? myOwnerId : ordered[0].owner_id);
  const m = ordered.find((x) => x.owner_id === ownerId) ?? ordered[0];
  const isFormer = former.includes(m);
  const h2hMax = Math.max(1, ...m.head_to_head.map((h) => Math.abs(h.wins - h.losses)));

  return (
    <View style={styles.stack}>
      <Picker
        label="Every manager, every season"
        items={ordered.map((x) => ({ key: x.owner_id, label: x.name ?? `Owner ${x.owner_id}`, dashed: former.includes(x) }))}
        value={m.owner_id}
        onChange={setPicked}
      />
      <View style={styles.title}>
        <Kicker>{`${isFormer ? 'Former manager' : 'Manager'} · career`}</Kicker>
        <Text style={styles.name} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
          {(m.name ?? '').toUpperCase()}
        </Text>
        <View style={kit.row}>
          <Body>{`${m.seasons.length} ${m.seasons.length === 1 ? 'season' : 'seasons'} · ${record(m.record)} regular season`}</Body>
          <Chip lit={m.titles > 0}>{m.titles ? `${m.titles} ${m.titles === 1 ? 'title' : 'titles'}` : 'No titles yet'}</Chip>
        </View>
      </View>

      <EliteCard tone="green" style={styles.card}>
        <View style={kit.grid2}>
          <View style={kit.half}>
            <Kicker lit>vs everyone</Kicker>
            <Big size={36}>{m.all_play_pct !== null ? `${m.all_play_pct.toFixed(1)}%` : '—'}</Big>
            <Body small>all-play, career</Body>
          </View>
          <View style={kit.half}>
            <Kicker>Per game</Kicker>
            <Big size={36}>{m.points_per_game?.toFixed(1) ?? '—'}</Big>
            <Body small>points, regular season</Body>
          </View>
        </View>
        <View style={kit.grid2}>
          <View style={kit.half}>
            <Kicker>Lineup IQ</Kicker>
            <Big size={36}>{m.avg_efficiency !== null ? `${m.avg_efficiency.toFixed(1)}%` : '—'}</Big>
            <Body small>career average</Body>
          </View>
          <View style={kit.half}>
            <Kicker>Career luck</Kicker>
            <Big size={36}>{m.career_luck !== null ? signed(m.career_luck) : '—'}</Big>
            <Body small>wins vs what the points earned</Body>
          </View>
        </View>
        {m.usually_carried_by && (
          <View style={[kit.between, kit.divider]}>
            <Kicker>Usually carried by</Kicker>
            <Text style={styles.carried}>{m.usually_carried_by}</Text>
          </View>
        )}
      </EliteCard>

      <Section title="Season by season" aside="finish">
        {[...m.seasons].reverse().map((s) => (
          <View key={s.season} style={[styles.season, s.champion && styles.champ]}>
            <View style={kit.between}>
              <View style={kit.half}>
                <Text style={styles.year}>{String(s.season)}</Text>
                <Body small>{s.team_name}</Body>
              </View>
              <Chip lit={s.champion}>{s.champion ? 'Champion' : s.finish ? `${ordinal(s.finish)} place` : 'In progress'}</Chip>
            </View>
            <View style={kit.grid2}>
              <View style={kit.half}>
                <Kicker>Record</Kicker>
                <Mono>{record(s.record)}</Mono>
              </View>
              <View style={kit.half}>
                <Kicker>Points</Kicker>
                <Mono>{s.points_rank ? `#${s.points_rank}` : '—'}</Mono>
              </View>
              <View style={kit.half}>
                <Kicker>IQ</Kicker>
                <Mono>{s.efficiency !== null ? `${s.efficiency.toFixed(1)}%` : '—'}</Mono>
              </View>
              <View style={kit.half}>
                <Kicker>Draft</Kicker>
                <Mono>{s.draft_rank ? `#${s.draft_rank}` : '—'}</Mono>
              </View>
            </View>
            <Body small>{`Carried by ${s.carried_by ?? '—'} · luck ${s.luck !== null ? signed(s.luck) : '—'}`}</Body>
          </View>
        ))}
      </Section>

      <Section title="Head to head" aside="all-time, playoffs too">
        <View style={kit.grid2}>
          <Sub lit>
            <Kicker lit>Owns</Kicker>
            <Big size={24} fit>{m.owns?.name ?? 'Nobody'}</Big>
            <Mono>{m.owns ? record(m.owns) : '—'}</Mono>
          </Sub>
          <Sub>
            <Kicker>Owned by</Kicker>
            <Big size={24} fit>{m.owned_by?.name ?? 'Nobody'}</Big>
            <Mono>{m.owned_by ? record(m.owned_by) : '—'}</Mono>
          </Sub>
        </View>
        {m.head_to_head.map((h) => (
          <View key={h.owner_id} style={styles.h2h}>
            <Text style={styles.h2hName} numberOfLines={1}>
              {h.name ?? '—'}
            </Text>
            <Diverging value={h.wins - h.losses} max={h2hMax} />
            <View style={styles.h2hRec}>
              <Mono>{record(h)}</Mono>
            </View>
          </View>
        ))}
      </Section>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  title: { gap: 6 },
  name: { fontFamily: ANTON, fontSize: 56, lineHeight: 68, color: Elite.cream },
  card: { padding: 18, gap: 14 },
  carried: { fontFamily: ANTON, fontSize: 30, color: GREEN },
  season: { gap: 8, padding: 12, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.04)', borderWidth: 1, borderColor: 'transparent' },
  champ: { backgroundColor: 'rgba(57,255,20,0.08)', borderColor: 'rgba(57,255,20,0.45)' },
  year: { fontFamily: ANTON, fontSize: 26, color: Elite.cream },
  h2h: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 28 },
  h2hName: { width: 96, color: Elite.cream, fontSize: 13, fontWeight: '600' },
  h2hRec: { width: 44, alignItems: 'flex-end' },
});
