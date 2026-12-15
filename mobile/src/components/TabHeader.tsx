import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { router, type Href } from 'expo-router';
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import { lampAt, LiveDot, OB, Wordmark } from '@/components/ob/Ob';
import { SettingsIcon, type SettingsIconName } from '@/components/settings/SettingsIcon';
import { Text } from '@/components/Text';
import { Colors, Fonts, OwnersBox, Radius, Spacing } from '@/constants/theme';
import { api } from '@/lib/api';
import { useAppearance } from '@/lib/appearance';
import { haptics } from '@/lib/haptics';
import { useActiveLeagueName, useMe, useMySettings, useMyUsername, useMyWeek, useOwnerPhotos } from '@/lib/queries';
import { gameView } from '@/lib/playoffGame';

// The bar across the top of every tab (2026-10 navigation pass): your
// league on the left — tap for the league picker (switch, join, or
// start one) — and you on
// the right, opening the account menu (Settings, Friends, Commissioner
// Tools, League Kitty, Help, Admin — the 2026-10-28 cleanup).
// Replaces the lone ⚙︎ that only Home had, so none of those were more
// than one tap from any tab.
export function TabHeader() {
  const accent = useAppearance().accent;
  const insets = useSafeAreaInsets();
  const me = useMe().data;
  const leagueName = useActiveLeagueName().data;
  const [menuOpen, setMenuOpen] = useState(false);
  // Your profile picture (Settings > Team Logo), else your initials.
  const photos = useOwnerPhotos();
  const photo = me?.owner_id != null ? photos.get(me.owner_id) : undefined;
  const initials = (me?.display_name ?? '?')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] ?? '')
    .join('')
    .toUpperCase();

  const league = (
    <Pressable
      onPress={() => {
        haptics.tap();
        // The league picker everyone sees on launch (new, or in 2+
        // leagues): your leagues as cards, plus Join and Create.
        router.push('/start');
      }}
      style={[styles.league, OwnersBox && styles.obLeague]}
      accessibilityRole="button"
      accessibilityLabel={`${leagueName ?? 'Your league'}. Switch leagues`}>
      {OwnersBox && <View style={styles.obDot} />}
      <Text style={[styles.leagueName, OwnersBox && styles.obLeagueName]} numberOfLines={1}>
        {leagueName ?? 'Leagues'}
      </Text>
      <Svg width={OwnersBox ? 10 : 12} height={OwnersBox ? 10 : 12} viewBox="0 0 24 24" fill="none" stroke={Colors.textSecondary} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round">
        <Path d="M6 9l6 6 6-6" />
      </Svg>
    </Pressable>
  );

  // Owners Box (components/ob/Ob.tsx; review round 2, option C): the
  // wordmark with your league under it (tap to switch), then your live
  // score, the bell and you.
  const obBrand = (
    <Pressable
      onPress={() => {
        haptics.tap();
        router.push('/start');
      }}
      style={styles.obBrand}
      accessibilityRole="button"
      accessibilityLabel={`${leagueName ?? 'Your league'}. Switch leagues`}>
      <Wordmark width={88} />
      <View style={styles.obLeagueLine}>
        <View style={styles.obDot} />
        <Text style={styles.obLeagueText} numberOfLines={1}>
          {(leagueName ?? 'Leagues').toUpperCase()}
        </Text>
        <Svg width={9} height={9} viewBox="0 0 24 24" fill="none" stroke={OB.mute} strokeWidth={2.8} strokeLinecap="round" strokeLinejoin="round">
          <Path d="M6 9l6 6 6-6" />
        </Svg>
      </View>
    </Pressable>
  );
  return (
    <View style={[styles.bar, { paddingTop: insets.top + 6 }]}>
      {OwnersBox ? obBrand : league}
      <View style={[styles.right, OwnersBox && styles.obRight]}>
        {OwnersBox && <ScoreChip />}
        <InboxBell />
        <Pressable
          onPress={() => {
            haptics.tap();
            setMenuOpen(true);
          }}
          style={[styles.avatar, { borderColor: accent }, OwnersBox && styles.obAvatar]}
          accessibilityRole="button"
          accessibilityLabel="Account menu">
          {photo ? (
            <Image source={{ uri: photo }} style={styles.avatarPhoto} contentFit="cover" accessible={false} />
          ) : (
            <Text style={[styles.avatarText, OwnersBox && styles.obAvatarText]}>{initials}</Text>
          )}
        </Pressable>
      </View>
      <AccountMenu
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        name={me?.display_name ?? null}
        isCommissioner={!!me?.is_commissioner}
        isSiteOwner={!!me?.is_site_owner}
      />
    </View>
  );
}

// Owners Box: your matchup's live score, up in the header (it opens the
// matchup). Hidden when there's no matchup this week.
function ScoreChip() {
  const m = useMyWeek().data?.matchup ?? null;
  if (!m || m.my_score === null) return null;
  const live = m.my_in_play + m.opponent_in_play > 0;
  // A playoff game spanning weeks shows its combined score (lib/playoffGame.ts).
  const g = gameView(m);
  const mine = g.myScore ?? 0;
  const theirs = g.oppScore ?? 0;
  return (
    <Pressable
      onPress={() => {
        haptics.tap();
        router.navigate({ pathname: '/matchup/[id]', params: { id: String(m.matchup_id) } });
      }}
      style={styles.obScore}
      accessibilityRole="button"
      accessibilityLabel={`Your ${g.game ? `${g.game.label.toLowerCase()}, combined` : 'matchup'}, ${mine.toFixed(1)} to ${theirs.toFixed(1)}`}>
      {live && <LiveDot size={6} />}
      <Text style={styles.obScoreMine}>{mine.toFixed(1)}</Text>
      <Text style={styles.obScoreThem}>{theirs.toFixed(1)}</Text>
    </Pressable>
  );
}

// The notification inbox's bell (2026-11-08), with what's unread.
function InboxBell() {
  const unread = useQuery({ queryKey: ['inbox-unread'], queryFn: api.notificationsUnread, refetchInterval: 60_000 }).data?.unread ?? 0;
  return (
    <Pressable
      onPress={() => {
        haptics.tap();
        router.push('/inbox' as Href);
      }}
      hitSlop={6}
      style={[styles.bell, OwnersBox && styles.obBell]}
      accessibilityRole="button"
      accessibilityLabel={unread ? `Notifications, ${unread} unread` : 'Notifications'}>
      <Svg width={OwnersBox ? 17 : 22} height={OwnersBox ? 17 : 22} viewBox="0 0 24 24" fill="none" stroke={Colors.text} strokeWidth={OwnersBox ? 1.8 : 2} strokeLinecap="round" strokeLinejoin="round">
        <Path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
        <Path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </Svg>
      {unread > 0 && (
        <View style={[styles.bellBadge, OwnersBox && styles.obBadge]}>
          <Text style={[styles.bellBadgeText, OwnersBox && styles.obBadgeText]}>{unread > 99 ? '99+' : unread}</Text>
        </View>
      )}
    </Pressable>
  );
}

// The account menu (2026-10-28 cleanup, the approved mockup): who you
// are and your league up top, then five things. The Lounge, Friends and
// My Bets live on the grid button; notifications and feedback are in
// Settings and Help.
function AccountMenu({ visible, onClose, name, isCommissioner, isSiteOwner }: { visible: boolean; onClose: () => void; name: string | null; isCommissioner: boolean; isSiteOwner: boolean }) {
  const insets = useSafeAreaInsets();
  const team = useMySettings().data?.team_name ?? null;
  const leagueName = useActiveLeagueName().data;
  const username = useMyUsername().data ?? null;
  const kitty = useQuery({ queryKey: ['kitty'], queryFn: api.kitty, enabled: visible, staleTime: 60_000 }).data;
  const money = (n: number) => `$${n % 1 === 0 ? n.toFixed(0) : n.toFixed(2)}`;
  const items: { label: string; sub: string; href: Href; icon: SettingsIconName }[] = [
    { label: 'Settings', sub: 'You, alerts, look, account', href: '/settings', icon: 'settings' },
    // Friends came back (2026-10-28): finding people, adding them and your
    // @username live there, and the trimmed menu had left it only in the Lounge.
    { label: 'Friends', sub: username ? `You're @${username} · find and add people` : 'Find and add people, pick your @username', href: '/friends' as Href, icon: 'friends' },
    ...(isCommissioner ? [{ label: 'Commissioner Tools', sub: 'Run your league', href: '/commissioner' as Href, icon: 'commissioner' as const }] : []),
    {
      label: 'League Kitty',
      sub: kitty ? `${money(kitty.collected)} in · ${money(kitty.outstanding)} owed` : 'Who owes the pot',
      href: '/kitty' as Href,
      icon: 'kitty',
    },
    { label: 'Help', sub: 'Glossary, tour, what’s new, feedback', href: { pathname: '/settings', params: { section: 'help' } }, icon: 'help' },
    ...(isSiteOwner ? [{ label: 'Admin', sub: 'Only you', href: '/admin' as Href, icon: 'admin' as const }] : []),
  ];
  function go(href: Href) {
    onClose();
    router.push(href);
  }
  const initials = (name ?? '?')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] ?? '')
    .join('')
    .toUpperCase();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close menu">
        <View style={[styles.menu, { marginTop: insets.top + 50 }]} accessibilityViewIsModal>
          <View style={styles.menuHead}>
            <View style={[styles.menuAvatar, { borderColor: Colors.accent }]}>
              <Text style={styles.menuAvatarText}>{initials}</Text>
            </View>
            <View style={styles.flex}>
              <Text style={styles.menuNameBig} numberOfLines={1}>
                {name ?? 'You'}
              </Text>
              {team ? (
                <Text style={styles.menuSub} numberOfLines={1}>
                  {team}
                </Text>
              ) : null}
            </View>
          </View>
          <Pressable onPress={() => go('/leagues')} accessibilityRole="button" accessibilityLabel={`League: ${leagueName ?? 'none'}. Switch, invite or join`} style={({ pressed }) => [styles.leagueRow, pressed && styles.menuItemPressed]}>
            <SettingsIcon name="league" />
            <View style={styles.flex}>
              <Text style={[styles.menuKicker, { color: Colors.accent }]}>LEAGUE</Text>
              <Text style={styles.menuText} numberOfLines={1}>
                {leagueName ?? 'Join or start one'}
              </Text>
            </View>
            <Text style={styles.menuSub}>Switch · invite</Text>
          </Pressable>
          {items.map((item, i) => (
            <Pressable
              key={item.label}
              onPress={() => go(item.href)}
              style={({ pressed }) => [styles.menuItem, i > 0 && styles.menuDivider, pressed && styles.menuItemPressed]}
              accessibilityRole="button"
              accessibilityHint={item.sub}>
              <SettingsIcon name={item.icon} />
              <View style={styles.flex}>
                <Text style={styles.menuText}>{item.label}</Text>
                <Text style={styles.menuSub} numberOfLines={1}>
                  {item.sub}
                </Text>
              </View>
              <Text style={styles.menuChevron}>›</Text>
            </Pressable>
          ))}
        </View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.md, paddingHorizontal: Spacing.lg, paddingBottom: 6 },
  league: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    minHeight: 34,
    borderRadius: Radius.pill,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    backgroundColor: 'rgba(18,21,29,0.9)',
  },
  leagueName: { color: Colors.text, fontFamily: Fonts.display, fontSize: 13, letterSpacing: 0.5, textTransform: 'uppercase', flexShrink: 1 },
  right: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  bell: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  bellBadge: { position: 'absolute', top: 0, right: -4, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, backgroundColor: '#ff3b5c', alignItems: 'center', justifyContent: 'center' },
  bellBadgeText: { color: '#fff', fontSize: 10, fontWeight: '800' },
  avatar: { width: 34, height: 34, borderRadius: 17, borderWidth: 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(18,21,29,0.9)', overflow: 'hidden' },
  avatarText: { color: Colors.text, fontSize: 12, fontWeight: '800' },
  avatarPhoto: { width: '100%', height: '100%', borderRadius: 17 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', alignItems: 'flex-end', paddingHorizontal: Spacing.lg },
  menu: { width: 300, maxWidth: '100%', borderRadius: 22, backgroundColor: '#12151d', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', overflow: 'hidden' },
  menuHead: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.06)' },
  menuAvatar: { width: 48, height: 48, borderRadius: 24, borderWidth: 2, alignItems: 'center', justifyContent: 'center', backgroundColor: '#1e2430' },
  menuAvatarText: { color: Colors.text, fontFamily: Fonts.display, fontSize: 18 },
  menuNameBig: { color: Colors.text, fontSize: 17, fontWeight: '700' },
  menuKicker: { fontSize: 11, fontWeight: '800', letterSpacing: 1.2 },
  leagueRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, backgroundColor: 'rgba(57,255,20,0.05)', borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.06)' },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16 },
  menuDivider: { borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.06)' },
  menuItemPressed: { backgroundColor: 'rgba(255,255,255,0.06)' },
  menuText: { color: Colors.text, fontSize: 15, fontWeight: '600' },
  menuSub: { color: Colors.textSecondary, fontSize: 12 },
  menuChevron: { color: '#5b6372', fontSize: 18 },
  flex: { flex: 1, minWidth: 0 },
  obRight: { gap: 8, flexShrink: 1 },
  obBrand: { gap: 3, flexShrink: 1 },
  obLeagueLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  obLeagueText: { color: OB.mute, fontFamily: Fonts.mono, fontSize: 9.5, letterSpacing: 1.4, flexShrink: 1 },
  obScore: { height: 32, paddingHorizontal: 11, borderRadius: 16, flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: 'rgba(14,18,16,0.92)', borderWidth: 1, borderColor: lampAt(0.35) },
  obScoreMine: { fontFamily: 'BigShoulders_800ExtraBold', fontSize: 17, lineHeight: 21, color: OB.ink, fontVariant: ['tabular-nums'] },
  obScoreThem: { fontFamily: 'BigShoulders_800ExtraBold', fontSize: 17, lineHeight: 21, color: OB.mute, fontVariant: ['tabular-nums'] },
  obLeague: { minHeight: 32, paddingHorizontal: 10, gap: 7, borderColor: OB.rim, backgroundColor: OB.glass },
  obDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: OB.lamp, shadowColor: OB.lamp, shadowOpacity: 0.9, shadowRadius: 5, shadowOffset: { width: 0, height: 0 } },
  obLeagueName: { fontFamily: Fonts.bodyMedium, fontSize: 12.5, letterSpacing: 0, textTransform: 'none' },
  obBell: { borderRadius: 17, borderWidth: 1, borderColor: OB.rim, backgroundColor: OB.glass },
  obBadge: { top: -3, right: -3, minWidth: 16, height: 16, borderRadius: 8, backgroundColor: OB.lamp },
  obBadgeText: { color: OB.void, fontFamily: Fonts.monoBold, fontSize: 9.5 },
  obAvatar: { borderWidth: 1.5, borderColor: lampAt(0.6), backgroundColor: OB.ink },
  obAvatarText: { color: OB.void, fontFamily: Fonts.bodyBold },
});
