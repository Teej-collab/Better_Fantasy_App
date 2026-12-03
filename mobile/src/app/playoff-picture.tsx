import { Image } from 'expo-image';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Display, Text } from '@/components/Text';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { WEB_BASE_URL } from '@/lib/api';
import { haptics } from '@/lib/haptics';

// Where the playoff push lands (2026-12-02, backend app/notifications/
// playoff_push.py): the league's full Playoff Picture, every team and its
// scenarios on one tall picture (the standings share link's Full image,
// drawn live on the web). Same as the web's /playoff-picture.

export default function PlayoffPictureScreen() {
  const insets = useSafeAreaInsets();
  const { s } = useLocalSearchParams<{ s?: string }>();
  const token = s && /^[A-Za-z0-9_-]{4,40}$/.test(s) ? s : null;
  const [ratio, setRatio] = useState(1080 / 3500);
  const [loading, setLoading] = useState(true);

  const open = (href: Href) => {
    haptics.tap();
    router.push(href);
  };

  return (
    <ScrollView contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 40 }]}>
      {token ? (
        <View>
          <Image
            source={{ uri: `${WEB_BASE_URL}/s/${token}/image?f=full` }}
            style={[styles.image, { aspectRatio: ratio }]}
            contentFit="contain"
            cachePolicy="none"
            onLoad={(e) => {
              setLoading(false);
              if (e.source.width && e.source.height) setRatio(e.source.width / e.source.height);
            }}
            onError={() => setLoading(false)}
            accessibilityLabel="The playoff picture: every team and its scenarios this week"
          />
          {loading && (
            <View style={styles.spinner}>
              <ActivityIndicator color={Colors.accent} />
              <Text style={styles.sub}>Drawing the playoff picture…</Text>
            </View>
          )}
        </View>
      ) : (
        <View style={styles.head}>
          <Display style={styles.title}>Playoff Picture</Display>
          <Text style={styles.sub}>That link is broken. Standings has every team&apos;s scenarios.</Text>
        </View>
      )}
      <View style={styles.row}>
        <Pressable
          onPress={() => open({ pathname: '/league', params: { section: 'standings', view: 'playoffs', mode: 'path' } } as unknown as Href)}
          accessibilityRole="button"
          style={({ pressed }) => [styles.button, styles.primary, pressed && styles.pressed]}
        >
          <Text style={styles.primaryText}>YOUR PATH</Text>
        </Pressable>
        <Pressable
          onPress={() => open({ pathname: '/league', params: { section: 'standings', view: 'playoffs' } } as unknown as Href)}
          accessibilityRole="button"
          style={({ pressed }) => [styles.button, styles.secondary, pressed && styles.pressed]}
        >
          <Text style={styles.secondaryText}>THE BRACKET</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: Spacing.lg, gap: Spacing.lg },
  head: { gap: 6 },
  title: { fontSize: 30 },
  sub: { color: Colors.textSecondary, fontSize: 14 },
  image: { width: '100%', borderRadius: 22, backgroundColor: '#12161c' },
  spinner: { position: 'absolute', top: 80, left: 0, right: 0, alignItems: 'center', gap: 10 },
  row: { flexDirection: 'row', gap: 12 },
  button: { flex: 1, minHeight: 50, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: '#39ff14' },
  primaryText: { color: '#0b0f14', fontWeight: '800', fontSize: 16, letterSpacing: 0.6 },
  secondary: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)' },
  secondaryText: { color: '#f5f4ec', fontWeight: '800', fontSize: 16, letterSpacing: 0.6 },
  pressed: { opacity: 0.7 },
});
