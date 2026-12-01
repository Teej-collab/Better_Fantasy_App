import { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import { ProjectionBoard } from '@/components/bracket/ProjectionBoard';
import { YourPath } from '@/components/bracket/YourPath';
import { WhatIfView } from '@/components/bracket/WhatIfView';
import { ShareSheet } from '@/components/ShareSheet';
import { Text } from '@/components/Text';
import { LoadingState, MessageState } from '@/components/ui';
import { Fonts } from '@/constants/theme';
import { api, WEB_BASE_URL, type ShareRef } from '@/lib/api';
import {
  EMPTY_SCENARIO,
  buildWorld,
  changeCount,
  decodeScenario,
  encodeScenario,
  isEmpty,
  recordOf,
  scenarioHeadline,
  type Scenario,
  type WorldTeam,
} from '@/lib/bracketEngine';
import { boardGames, lastPlayedWeek, todayWorld } from '@/lib/bracketBoard';
import { haptics } from '@/lib/haptics';
import { useMe, usePlayoffLive, usePlayoffOdds, usePlayoffWorld, useSeasons } from '@/lib/queries';

// The Bracket (2026-10): one world — reality or the user's what-if —
// shown three ways, switched from the pill in the top left: the Bracket
// (drawn like a CFP projection graphic since 2026-12-01, ProjectionBoard),
// Your Path (every way in, YourPath) and What-If. A
// shared what-if opens straight into its world (?w=, the web's format).

type Mode = 'full' | 'path' | 'whatif';
const MODES: { key: Mode; label: string; hint: string }[] = [
  { key: 'full', label: 'Bracket', hint: 'Every bracket, start to finish' },
  { key: 'path', label: 'Your Path', hint: 'Every way in, and what to root for' },
  { key: 'whatif', label: 'What-If', hint: 'Flip results, pick winners, share it' },
];

/** The whole Bracket experience. `embedded` (the Standings tab's
 *  Playoffs view) renders inline in the page's own scroll view; the
 *  standalone /bracket screen gives it a scroll view of its own. */
export function BracketExperience({
  initialMode,
  initialW,
  embedded = false,
}: {
  initialMode?: string;
  initialW?: string;
  embedded?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const params = { mode: initialMode, w: initialW };
  const shared = useMemo(() => decodeScenario(params.w), [params.w]);
  const season = useSeasons().data?.[0] ?? null;
  const me = useMe().data;
  const q = usePlayoffWorld(season);
  const world = q.data;
  const [mode, setMode] = useState<Mode>(params.mode === 'whatif' || params.mode === 'path' ? params.mode : isEmpty(shared.scenario) ? 'full' : 'whatif');
  const [menuOpen, setMenuOpen] = useState(false);
  const [scenario, setScenario] = useState<Scenario>(shared.scenario);
  const [meChoice, setMeChoice] = useState<number | null>(shared.me);
  const [pathChoice, setPathChoice] = useState<number | null>(null);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [sheet, setSheet] = useState<{ ref: ShareRef; title: string } | null>(null);

  // Playoff chances for "me": reality, and the what-if world (its
  // request waits until the taps settle).
  const myTeamId = world?.teams.find((t) => t.owner_id === me?.owner_id)?.team_id ?? null;
  const focusTeam = meChoice ?? myTeamId;
  const encoded = isEmpty(scenario) ? '' : encodeScenario(scenario);
  const [settled, setSettled] = useState(encoded);
  useEffect(() => {
    const t = setTimeout(() => setSettled(encoded), 450);
    return () => clearTimeout(t);
  }, [encoded]);
  const realQ = usePlayoffOdds(world ? season : null, focusTeam);
  // The Living Bracket: each live game's chance to advance, every minute.
  const liveQ = usePlayoffLive(season, world?.status === 'live');
  const altQ = usePlayoffOdds(world && settled ? season : null, focusTeam, settled);
  const realOdds = realQ.data ?? null;
  // While a new what-if is simulating, the last numbers stay on screen
  // (marked "updating") — blanking them collapsed the page and made it
  // jump on every tap.
  const altOdds = altQ.data ?? null;
  const oddsUpdating = (encoded !== '' && (settled !== encoded || altQ.isFetching)) || realQ.isFetching;

  // Records and seeds come from the same simulated seasons as the odds;
  // a what-if keeps its last simulation on screen until the new one lands.
  const base = useMemo(() => (world ? buildWorld(world, EMPTY_SCENARIO, realOdds?.teams) : null), [world, realOdds]);
  const alt = useMemo(
    () => (world ? buildWorld(world, scenario, (altOdds ?? realOdds)?.teams) : null),
    [world, scenario, altOdds, realOdds],
  );
  // The Bracket tab seeds teams as the standings stand today ("if the
  // season ended today"), not from the simulated seasons.
  const today = useMemo(() => (world ? buildWorld(todayWorld(world)) : null), [world]);

  if (q.isPending || season === null) return <LoadingState />;
  if (!world || !base || !alt || !today) return <MessageState message="The bracket appears once the league's playoff settings are in place." />;

  const teams: Record<number, WorldTeam> = {};
  for (const t of world.teams) teams[t.team_id] = t;
  const myTeam = world.teams.find((t) => t.owner_id === me?.owner_id)?.team_id ?? null;
  const meId = meChoice !== null && teams[meChoice] ? meChoice : (myTeam ?? world.teams[0].team_id);
  const shown = isEmpty(scenario) ? base : alt;
  const records: Record<number, string> = {};
  for (const r of shown.standings) records[r.team_id] = recordOf(r);
  const current = MODES.find((m) => m.key === mode)!;
  const board = isEmpty(scenario) ? today : alt;
  const boardRecords: Record<number, string> = {};
  for (const r of board.standings) boardRecords[r.team_id] = recordOf(r);

  const changeScenario = (s: Scenario) => {
    setScenario(s);
    setShareNote(null);
  };
  const share = async (to: 'chat' | 'sheet') => {
    const headline = `What if… ${scenarioHeadline(world, alt, meId)}`;
    if (to === 'sheet') {
      // A card link like every other share (2026-11-23): it opens this
      // exact world in the app, where the old /standings link opened the web.
      const row = alt.standings.find((r) => r.team_id === meId);
      if (!row) return;
      setSheet({
        title: headline,
        ref: { kind: 'whatif', season, scenario: encodeScenario(scenario, meId), team_id: meId, record: recordOf(row), seed: row.seed, place: alt.places[meId] ?? null },
      });
      return;
    }
    const text = `${headline}. See it: ${WEB_BASE_URL}/standings?view=playoffs&mode=whatif&w=${encodeScenario(scenario, meId)}`;
    try {
      await api.shareToLeagueChat(text);
      haptics.success();
      setShareNote('Posted to the league chat.');
    } catch {
      setShareNote("Couldn't post it — try Share instead.");
    }
  };

  const body = (
    <>
        <View style={styles.top}>
          <Pressable
            onPress={() => {
              haptics.tap();
              setMenuOpen(true);
            }}
            style={styles.pill}
            accessibilityRole="button"
            accessibilityLabel={`View: ${current.label}. Change view`}>
            <Text style={styles.pillText}>{current.label.toUpperCase()}</Text>
            <Svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="#0d1016" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
              <Path d="M6 9l6 6 6-6" />
            </Svg>
          </Pressable>
          {mode !== 'full' && (
            <Text style={styles.status} numberOfLines={2}>
              {world.status === 'live'
                ? 'Live — real results, favorites for what’s left'
                : 'Projected from 10,000 simulated seasons · playoff games go to the favorite'}
            </Text>
          )}
        </View>

        {!isEmpty(scenario) && mode !== 'whatif' && (
          <View style={styles.banner}>
            <Text style={styles.bannerTitle}>WHAT-IF WORLD · {changeCount(scenario)} CHANGE{changeCount(scenario) > 1 ? 'S' : ''}</Text>
            <Text style={styles.bannerText}>{scenarioHeadline(world, alt, meId)}.</Text>
            <View style={styles.bannerRow}>
              <Pressable onPress={() => setMode('whatif')} style={styles.bannerBtn} accessibilityRole="button">
                <Text style={styles.bannerBtnText}>EDIT</Text>
              </Pressable>
              <Pressable onPress={() => changeScenario(EMPTY_SCENARIO)} style={[styles.bannerBtn, styles.bannerBtnGhost]} accessibilityRole="button">
                <Text style={[styles.bannerBtnText, styles.bannerGhostText]}>BACK TO REALITY</Text>
              </Pressable>
            </View>
          </View>
        )}

        {mode === 'full' && (
          <ProjectionBoard
            world={world}
            games={boardGames(board)}
            teams={teams}
            records={boardRecords}
            me={meId}
            season={season}
            week={lastPlayedWeek(world)}
            whatIf={!isEmpty(scenario)}
            chances={liveQ.data?.games ?? {}}
            liveWeek={liveQ.data?.week ?? null}
            titleOdds={Object.fromEntries((realOdds?.teams ?? []).map((t) => [t.team_id, t.title_pct]))}
            onTeam={(t) => {
              setPathChoice(t);
              setMode('path');
            }}
          />
        )}
        {mode === 'path' && (
          <YourPath season={season} world={world} today={today} teams={teams} team={pathChoice !== null && teams[pathChoice] ? pathChoice : meId} onTeam={setPathChoice} />
        )}
        {mode === 'whatif' && (
          <WhatIfView
            world={world}
            base={base}
            alt={alt}
            teams={teams}
            scenario={scenario}
            onScenario={changeScenario}
            me={meId}
            onMe={(t) => {
              setMeChoice(t);
              changeScenario(EMPTY_SCENARIO);
            }}
            onShare={(to) => void share(to)}
            shareNote={shareNote}
            realOdds={realOdds}
            altOdds={encoded ? altOdds : null}
            oddsUpdating={oddsUpdating}
          />
        )}
    </>
  );

  return (
    <View style={embedded ? styles.embedded : styles.screen}>
      {embedded ? body : <ScrollView contentContainerStyle={{ paddingTop: 12, paddingBottom: insets.bottom + 48, gap: 14 }}>{body}</ScrollView>}

      {sheet && <ShareSheet shareRef={sheet.ref} title={sheet.title} onClose={() => setSheet(null)} />}

      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setMenuOpen(false)} accessibilityLabel="Close">
          <View style={[styles.menu, { marginTop: insets.top + 100 }]} accessibilityViewIsModal>
            {MODES.map((m) => (
              <Pressable
                key={m.key}
                onPress={() => {
                  haptics.tap();
                  setMode(m.key);
                  setMenuOpen(false);
                }}
                style={({ pressed }) => [styles.menuItem, m.key === mode && styles.menuItemOn, pressed && styles.menuPressed]}
                accessibilityRole="button"
                accessibilityState={{ selected: m.key === mode }}>
                <Text style={[styles.menuLabel, m.key === mode && styles.menuLabelOn]}>{m.label}</Text>
                <Text style={styles.menuHint}>{m.hint}</Text>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#0d1016' },
  // Inline in the League tab, which already pads its content by 16 —
  // the bracket's own sections bring their own margins.
  embedded: { gap: 14, marginHorizontal: -16 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 38, paddingHorizontal: 14, borderRadius: 19, backgroundColor: '#eceef1' },
  pillText: { fontFamily: Fonts.display, fontSize: 14, letterSpacing: 1, color: '#0d1016' },
  status: { flex: 1, fontSize: 12, color: '#9aa3b2' },
  banner: { marginHorizontal: 16, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: '#39ff14', backgroundColor: 'rgba(57,255,20,0.06)', gap: 6 },
  bannerTitle: { fontFamily: Fonts.display, fontSize: 13, letterSpacing: 1, color: '#39ff14' },
  bannerText: { fontSize: 14, color: '#eceef1' },
  bannerRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  bannerBtn: { minHeight: 36, paddingHorizontal: 14, borderRadius: 18, backgroundColor: '#39ff14', justifyContent: 'center' },
  bannerBtnGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)' },
  bannerBtnText: { fontFamily: Fonts.display, fontSize: 13, color: '#0d1016' },
  bannerGhostText: { color: '#eceef1' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', paddingHorizontal: 16 },
  menu: { alignSelf: 'flex-start', minWidth: 260, borderRadius: 16, backgroundColor: '#12161c', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', paddingVertical: 6, overflow: 'hidden' },
  menuItem: { paddingHorizontal: 16, paddingVertical: 12, gap: 2 },
  menuItemOn: { backgroundColor: 'rgba(57,255,20,0.08)' },
  menuPressed: { backgroundColor: 'rgba(255,255,255,0.06)' },
  menuLabel: { fontSize: 16, fontWeight: '700', color: '#eceef1' },
  menuLabelOn: { color: '#39ff14' },
  menuHint: { fontSize: 12, color: '#9aa3b2' },
});
