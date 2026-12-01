import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, Share, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import { ANTON, Elite, EliteSegmented } from '@/components/elite/Elite';
import { Text } from '@/components/Text';
import { Spacing } from '@/constants/theme';
import { api, WEB_BASE_URL, type ShareRef } from '@/lib/api';
import { multiShare } from '@/lib/multiShare';
import { haptics } from '@/lib/haptics';

// Post and Story send the picture alone; Link sends the link alone, which
// unfurls into the Wide card. Never both: iMessage turned the link into a
// second card under the picture (2026-11-11).
type Format = 'all' | 'full' | 'post' | 'story' | 'link';

const SITE = WEB_BASE_URL || 'https://weekend-league-web.vercel.app';
// The link card first (2026-11-17): one line of text and one link that
// unfurls into the card, and opens the app for anyone who has it. Post
// and Story still send the picture itself, for socials.
// Full (2026-11-29, matchups only, first): the whole head-to-head as one
// tall picture, both benches and who shoulda started. Its height follows
// the rosters, so the preview just fits it.
const FORMATS: { key: Format; label: string; ratio: number }[] = [
  { key: 'full', label: 'Full', ratio: 1080 / 2600 },
  { key: 'link', label: 'Card', ratio: 1200 / 630 },
  { key: 'post', label: 'Post', ratio: 1080 / 1350 },
  { key: 'story', label: 'Story', ratio: 1080 / 1920 },
];

// The share overhaul (2026-11-10): a designed card, drawn by the web
// (frontend/src/app/s/[token]/image), instead of a screenshot of the
// screen. Sharing makes a public link (backend app/routers/share.py)
// that the card, the league chat and anyone outside the league can
// open. The web's twin is frontend/src/components/share/ShareButton.tsx.
export function ShareButton({ shareRef, title, label = 'Share ↗' }: { shareRef: ShareRef; title: string; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        onPress={() => {
          haptics.tap();
          setOpen(true);
        }}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`Share ${title}`}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
        <Text style={styles.buttonText}>{label}</Text>
      </Pressable>
      {open && <ShareSheet shareRef={shareRef} title={title} onClose={() => setOpen(false)} />}
    </>
  );
}

function Icon({ d }: { d: string }) {
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke={Elite.cream} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <Path d={d} />
    </Svg>
  );
}

// Also opened straight from a screen with its own Share button (What-If).
// `paths`: a scenario guide's path count (Your Path), which adds "All
// cards" (2026-12-01): the guide and every path card sent together, as a
// photo stack in Messages (lib/multiShare.ts). A build without that
// module sends one link that opens all the cards to swipe through.
export function ShareSheet({ shareRef, title, onClose, paths = 0 }: { shareRef: ShareRef; title: string; onClose: () => void; paths?: number }) {
  const insets = useSafeAreaInsets();
  const [token, setToken] = useState<string | null>(null);
  // A matchup keeps one share link, so its picture's address never
  // changes, and expo-image kept the first one drawn on disk: a link made
  // mid-game showed that live picture, without Shoulda coulda woulda,
  // long after the game was final (2026-12-01). So the preview isn't kept
  // on disk (the web caches each picture a minute, the latest after that
  // while it redraws), and each opening sends a link Messages hasn't seen,
  // so its preview isn't the one it saved the first time. The pictures
  // themselves keep one address each: a fresh address per opening made
  // the web redraw Full from scratch every time, 10 seconds, and the
  // preview gave up.
  const [openedAt] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const formats = [
    ...(paths > 0 ? [{ key: 'all' as const, label: 'All cards', ratio: 1080 / 1350 }] : []),
    ...FORMATS.filter((f) => f.key !== 'full' || shareRef.kind === 'matchup' || shareRef.kind === 'standings'),
  ];
  const [format, setFormat] = useState<Format>(formats[0].key);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .createShareLink(shareRef)
      .then((r) => live && setToken(r.token))
      .catch((e) => live && setError(e instanceof Error ? e.message : "Couldn't make a share link."));
    return () => {
      live = false;
    };
    // One link per sheet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const link = token ? `${SITE}/s/${token}?v=${openedAt}` : null;
  const imageUrl = token && format !== 'all' ? `${SITE}/s/${token}/image?f=${format === 'link' ? 'wide' : format}` : null;
  // All cards: the guide, then each path (the image route's p picks one).
  const allUrls = token ? [`${SITE}/s/${token}/image?f=post`, ...Array.from({ length: paths }, (_, i) => `${SITE}/s/${token}/image?f=post&p=${i + 1}`)] : [];

  // Every format is drawn as soon as the link exists, so the one picked
  // next (Full is the slow one) is ready on the web by then.
  useEffect(() => {
    if (!token) return;
    for (const f of formats) if (f.key !== 'all') void fetch(`${SITE}/s/${token}/image?f=${f.key === 'link' ? 'wide' : f.key}`).catch(() => undefined);
    for (const url of allUrls.slice(1)) void fetch(url).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  const ratio = formats.find((f) => f.key === format)!.ratio;

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError(null);
    setNote(null);
    try {
      await action();
    } catch (e) {
      haptics.error();
      setError(e instanceof Error ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(null);
    }
  }

  // Through the phone's own share sheet (Messages, Instagram, Save
  // Image…): the picture alone, or for Link the link alone. Falls back to
  // the link on a build without the file module.
  async function shareOut() {
    if (!link) return;
    if (format === 'all' && multiShare) {
      const { File, Paths } = await import('expo-file-system');
      const files = await Promise.all(
        allUrls.map(async (url, i) => {
          const dest = new File(Paths.cache, `weekend-${token}-card-${i}.png`);
          if (dest.exists) dest.delete();
          return (await File.downloadFileAsync(url, dest)).uri;
        }),
      );
      await multiShare.shareFiles(files);
      return;
    }
    if (format === 'all') {
      const line = `${title}: all ${paths + 1} cards`;
      await Share.share(Platform.OS === 'ios' ? { message: line, url: link } : { message: `${line}\n${link}` });
      return;
    }
    if (!imageUrl) return;
    if (format === 'link') {
      // iOS: the link as its own item, so Messages shows the card under the text.
      await Share.share(Platform.OS === 'ios' ? { message: title, url: link } : { message: `${title}\n${link}` });
      return;
    }
    let file: string | null = null;
    try {
      const { File, Paths } = await import('expo-file-system');
      const dest = new File(Paths.cache, `weekend-${token}-${format}.png`);
      if (dest.exists) dest.delete();
      file = (await File.downloadFileAsync(imageUrl, dest)).uri;
    } catch {
      file = null;
    }
    if (file && Platform.OS === 'ios') {
      await Share.share({ url: file });
    } else if (file) {
      const Sharing = await import('expo-sharing');
      await Sharing.shareAsync(file, { mimeType: 'image/png', dialogTitle: title });
    } else {
      await Share.share({ message: `${title} ${link}` });
    }
  }

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, Spacing.lg) }]}>
        <View style={styles.header}>
          <Text style={styles.title}>SHARE</Text>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={8} style={styles.close}>
            <Icon d="M6 6l12 12M18 6 6 18" />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.body}>
          {format === 'all' ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} snapToInterval={262} decelerationRate="fast" contentContainerStyle={{ gap: 12 }}>
              {allUrls.map((url, i) => (
                <View key={url} style={[styles.preview, styles.allCard]}>
                  <Image source={{ uri: url }} cachePolicy="none" style={StyleSheet.absoluteFill} contentFit="contain" transition={150} accessibilityLabel={i === 0 ? `${title}: the guide` : `${title}: path ${i}`} />
                </View>
              ))}
            </ScrollView>
          ) : (
          <View style={[styles.preview, { aspectRatio: ratio, maxHeight: format === 'story' || format === 'full' ? 420 : undefined }]}>
            {imageUrl ? (
              <>
                {loading && <ActivityIndicator color={Elite.green} />}
                {/* Keyed by address, so a format still loading never shows the last one's picture. */}
                <Image
                  key={imageUrl}
                  source={{ uri: imageUrl }}
                  cachePolicy="none"
                  style={StyleSheet.absoluteFill}
                  contentFit="contain"
                  transition={150}
                  accessibilityLabel={title}
                  onLoadStart={() => setLoading(true)}
                  onLoad={() => setLoading(false)}
                  onError={() => setLoading(false)}
                />
              </>
            ) : error ? null : (
              <ActivityIndicator color={Elite.green} />
            )}
          </View>
          )}

          <EliteSegmented options={formats.map((f) => ({ key: f.key, label: f.label }))} value={format} onChange={setFormat} />
          <Text style={styles.hint}>
            {format === 'all' && multiShare
              ? `Sends all ${paths + 1} cards at once, the guide and every path. In Messages they arrive as a stack to swipe through.`
              : format === 'all'
              ? `Sends one link that opens all ${paths + 1} cards, the guide and every path, to swipe through. In the app for anyone who has it, on the web for anyone else.`
              : format === 'full' && shareRef.kind === 'standings'
              ? 'Sends the playoff picture: the standings and what this week decides for every team.'
              : format === 'full'
              ? 'Sends the whole head-to-head as a picture: both lineups, both benches, who shoulda started, and what it means for the playoffs.'
              : format === 'post'
              ? 'Sends the picture, sized for group chats.'
              : format === 'story'
                ? 'Sends the picture, full screen for stories.'
                : 'Sends one line and this card. Anyone with the app opens it right there; anyone else sees it on the web.'}
          </Text>

          {error && <Text style={styles.error}>{error}</Text>}
          {note && <Text style={styles.note}>{note}</Text>}
        </ScrollView>

        <View style={styles.dests}>
          <Dest
            label="League chat"
            hot
            busy={busy === 'chat'}
            disabled={!link}
            d="M4 5h16v11H9l-5 4z"
            onPress={() =>
              void run('chat', async () => {
                await api.shareToLeagueChat(`${title} ${link}`);
                haptics.success();
                setNote('Posted to the league chat.');
              })
            }
          />
          <Dest label="Share" busy={busy === 'out'} disabled={!link} d="M12 15V4M7 9l5-5 5 5M5 14v5h14v-5" onPress={() => void run('out', shareOut)} />
          <Dest
            label="Copy link"
            busy={busy === 'copy'}
            disabled={!link}
            d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"
            onPress={() =>
              void run('copy', async () => {
                await Clipboard.setStringAsync(link!);
                haptics.success();
                setNote('Link copied.');
              })
            }
          />
        </View>
      </View>
    </Modal>
  );
}

function Dest(props: { label: string; d: string; onPress: () => void; hot?: boolean; busy?: boolean; disabled?: boolean }) {
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.disabled || props.busy}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      style={({ pressed }) => [styles.dest, (pressed || props.disabled) && styles.pressed]}>
      <View style={[styles.destIcon, props.hot && styles.destHot]}>{props.busy ? <ActivityIndicator color={Elite.green} /> : <Icon d={props.d} />}</View>
      <Text style={styles.destLabel}>{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { alignSelf: 'flex-end', minHeight: 32, justifyContent: 'center', paddingHorizontal: 4 },
  buttonText: { color: Elite.soft, fontSize: 13, fontWeight: '700' },
  pressed: { opacity: 0.55 },
  sheet: { flex: 1, backgroundColor: '#0b0f14' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  title: { fontFamily: ANTON, fontSize: 24, color: Elite.green, letterSpacing: 1, textShadowColor: 'rgba(57,255,20,0.7)', textShadowRadius: 10 },
  close: { width: 44, height: 44, borderRadius: 14, backgroundColor: Elite.card, borderWidth: 1, borderColor: Elite.line, alignItems: 'center', justifyContent: 'center' },
  body: { paddingHorizontal: Spacing.lg, gap: Spacing.md, paddingBottom: Spacing.lg },
  preview: { width: '100%', alignSelf: 'center', borderRadius: 18, backgroundColor: Elite.card, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  allCard: { width: 250, aspectRatio: 1080 / 1350 },
  hint: { color: Elite.faint, fontSize: 13, lineHeight: 18 },
  error: { color: '#f87171', fontSize: 14, fontWeight: '600' },
  note: { color: Elite.green, fontSize: 14, fontWeight: '600' },
  dests: { flexDirection: 'row', justifyContent: 'space-around', paddingHorizontal: Spacing.lg, paddingTop: Spacing.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Elite.line },
  dest: { alignItems: 'center', gap: 6, minWidth: 72 },
  destIcon: { width: 56, height: 56, borderRadius: 18, backgroundColor: Elite.card, borderWidth: 1, borderColor: Elite.line, alignItems: 'center', justifyContent: 'center' },
  destHot: { borderColor: Elite.green, backgroundColor: '#0f1a12' },
  destLabel: { color: Elite.cream, fontSize: 12, fontWeight: '600' },
});
