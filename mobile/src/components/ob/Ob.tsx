import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, type ReactNode } from 'react';
import { Image, Pressable, StyleSheet, View, useWindowDimensions, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';
import Svg, { Defs, Ellipse, LinearGradient as SvgLinear, Path, Polygon, RadialGradient, Stop } from 'react-native-svg';

import { Text } from '@/components/Text';
import { Colors, Fonts, ObPalette, withAlpha } from '@/constants/theme';
import { haptics } from '@/lib/haptics';
import { BACKGROUND_STILL } from '@/lib/motion';

import { WORDMARK_PATHS, WORDMARK_VIEWBOX } from './wordmark';

// The Owners Box look (Settings > Look > Owners Box, 2026-11-17): the
// suite at night. One floodlight rising from the open box on each screen,
// smoked-glass panels, scoreboard numbers, and green only ever as light.
// Approved from the "Owners Box Prototype" artifact.
// The light is your accent (2026-11-23), green unless you pick another
// or a color theme brings its own; the dark behind it is the color
// theme's (constants/theme.ts OB_PALETTES).
const LAMP = Colors.accent;

// The light, mixed toward white: its hot center.
function hot(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c: number) => Math.round(c + (255 - c) * 0.78).toString(16).padStart(2, '0');
  return `#${mix((n >> 16) & 255)}${mix((n >> 8) & 255)}${mix(n & 255)}`;
}

export const OB = {
  void: ObPalette.void,
  night: ObPalette.bg,
  // Mostly solid (2026-11-23): at 3% white the hex wall behind showed
  // through enough to make cards hard to read. Still a touch of it.
  glass: withAlpha(ObPalette.surface, 0.9),
  glass2: 'rgba(255,255,255,0.06)',
  rim: 'rgba(255,255,255,0.075)',
  rim2: 'rgba(255,255,255,0.13)',
  ink: '#f2f3ee',
  ink2: '#c8ccd2',
  mute: '#808894',
  dim: '#4b525c',
  lamp: LAMP,
  lampHi: hot(LAMP),
  live: '#ff4d4d',
  warn: '#ffcf7a',
  display: 'BigShoulders_800ExtraBold',
  displayBlack: 'BigShoulders_900Black',
} as const;

/** The light at an opacity, for washes, rims and glows. */
export const lampAt = (alpha: number) => withAlpha(LAMP, alpha);

/** A smoked-glass panel. `lit` is the one panel on a screen that matters:
 *  a green edge of light along its top and a glow falling from it. */
export function ObPane({
  lit = false,
  light = LAMP,
  style,
  contentStyle,
  radius = 22,
  onPress,
  label,
  children,
}: {
  lit?: boolean;
  // The lit pane's light: the accent, or the Your Week card's own color.
  light?: string;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  radius?: number;
  onPress?: () => void;
  label?: string;
  children: ReactNode;
}) {
  const body = (
    <View style={[styles.pane, { borderRadius: radius }, lit && styles.paneLit, lit && { borderColor: withAlpha(light, 0.2) }, onPress ? null : style]}>
      <LinearGradient
        pointerEvents="none"
        colors={lit ? [withAlpha(light, 0.13), withAlpha(light, 0)] : ['rgba(255,255,255,0.035)', 'rgba(255,255,255,0)']}
        locations={[0, 0.55]}
        style={StyleSheet.absoluteFill}
      />
      {lit && <LitEdge color={light} />}
      <View style={[styles.paneBody, contentStyle]}>{children}</View>
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [style, pressed && styles.pressed]}>
      {body}
    </Pressable>
  );
}

// The light running along a lit panel's top edge.
function LitEdge({ color = LAMP }: { color?: string }) {
  const reduce = useReducedMotion();
  const x = useSharedValue(0);
  useEffect(() => {
    if (reduce) return;
    x.value = withRepeat(withSequence(withTiming(1, { duration: 2600, easing: Easing.inOut(Easing.quad) }), withTiming(0, { duration: 2600, easing: Easing.inOut(Easing.quad) })), -1);
  }, [reduce, x]);
  const move = useAnimatedStyle(() => ({ left: `${10 + x.value * 40}%` }));
  return (
    <Animated.View pointerEvents="none" style={[styles.edge, move]}>
      <LinearGradient colors={[withAlpha(color, 0), color, withAlpha(color, 0)]} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={StyleSheet.absoluteFill} />
    </Animated.View>
  );
}

/** The lit look as a layer, for a card that lays out its own children
 *  (the elite cards): the green wash and the light along the top. */
export function ObLitLayer() {
  return (
    <>
      <LinearGradient pointerEvents="none" colors={[lampAt(0.13), lampAt(0)]} locations={[0, 0.55]} style={StyleSheet.absoluteFill} />
      <LitEdge />
    </>
  );
}

/** What stands in for a honeycomb cell (option 1 "Numerals"): a circle,
 *  not a box. A photo fills it; without one it's a placeholder holding the
 *  initials or number, so every team keeps its spot (2026-11-17: a bare
 *  number lost the placeholder). Green ring when it's yours or lit. A cell
 *  filled with a light color (a dot, a podium place, a won game) is a chip
 *  of that color so its dark text still reads. A `badge` (a rank) is a
 *  small tag on the corner, never under the photo. */
export function ObCell({
  width,
  color,
  fill,
  image,
  badge,
  style,
  children,
}: {
  width: number;
  color?: string;
  fill?: string;
  image?: string | null;
  badge?: string | number | null;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}) {
  const lit = color === OB.lamp || color === '#39ff14' || color === OB.ink;
  const solid = fill ? isLight(fill) : false;
  const round = { width, height: width, borderRadius: width / 2 };
  return (
    <View style={[{ width, height: width, alignItems: 'center', justifyContent: 'center' }, style]}>
      {image ? (
        <Image source={{ uri: image }} style={[round, lit ? styles.ringLit : styles.ring]} resizeMode="cover" />
      ) : solid ? (
        <View style={[round, styles.center, { backgroundColor: fill }]}>{children}</View>
      ) : (
        <View style={[round, styles.center, styles.placeholder, lit ? styles.ringLit : styles.ring]}>{children}</View>
      )}
      {badge !== undefined && badge !== null && (
        <View style={[styles.cellTag, lit && styles.cellTagLit]}>
          <Text style={[styles.cellTagText, lit && { color: OB.lamp }]} numberOfLines={1}>
            {badge}
          </Text>
        </View>
      )}
    </View>
  );
}

function isLight(color: string): boolean {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const l = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  return l > 0.3;
}

/** A player, round: his headshot over a faint team logo. Green ring when lit. */
export function ObPortrait({ width, headshot, logo, color }: { width: number; headshot?: string | null; logo?: string | null; color?: string }) {
  const lit = color === OB.lamp || color === '#39ff14' || color === OB.ink;
  return (
    <View style={[styles.center, { width, height: width, borderRadius: width / 2, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.04)' }, lit ? styles.ringLit : styles.ring]}>
      {logo ? <Image source={{ uri: logo }} style={{ position: 'absolute', width: width * 0.9, height: width * 0.9, opacity: headshot ? 0.18 : 1 }} resizeMode="contain" /> : null}
      {headshot ? <Image source={{ uri: headshot }} style={{ position: 'absolute', bottom: 0, width: width * 1.25, height: width * 0.92 }} resizeMode="contain" /> : null}
    </View>
  );
}

/** The floodlight behind a screen: a cone of green light from the top
 *  center, slowly breathing. Replaces the honeycomb. */
// `over`: drawn on top of the hex wall (HoneycombBackground), so no fill
// of its own.
export function Floodlight({ soft = false, over = false }: { soft?: boolean; over?: boolean }) {
  const { width } = useWindowDimensions();
  // Held still on Android with the rest of the background (lib/motion.ts).
  const reduce = useReducedMotion() || BACKGROUND_STILL;
  const o = useSharedValue(1);
  useEffect(() => {
    if (reduce) return;
    o.value = withRepeat(withSequence(withTiming(0.75, { duration: 4000 }), withTiming(1, { duration: 4000 })), -1);
  }, [reduce, o]);
  const breathe = useAnimatedStyle(() => ({ opacity: o.value * (soft ? 0.55 : 1) }));
  const w = width;
  const h = 560;
  const c = w / 2;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, !over && { backgroundColor: OB.night }]}>
      <Animated.View style={[styles.flood, breathe]}>
        <Svg width={w} height={h}>
          <Defs>
            <SvgLinear id="cone" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={OB.lamp} stopOpacity={0.16} />
              <Stop offset="0.75" stopColor={OB.lamp} stopOpacity={0} />
            </SvgLinear>
            <RadialGradient id="halo" cx="50%" cy="0%" rx="65%" ry="70%">
              <Stop offset="0" stopColor={OB.lamp} stopOpacity={0.12} />
              <Stop offset="1" stopColor={OB.lamp} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient id="hot" cx="50%" cy="0%" rx="50%" ry="100%">
              <Stop offset="0" stopColor={OB.lampHi} stopOpacity={0.45} />
              <Stop offset="1" stopColor={OB.lampHi} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Ellipse cx={c} cy={0} rx={w * 0.75} ry={h * 0.8} fill="url(#halo)" />
          <Polygon points={`${c - 36},0 ${c + 36},0 ${c + w * 0.42},${h} ${c - w * 0.42},${h}`} fill="url(#cone)" />
          <Ellipse cx={c} cy={0} rx={90} ry={34} fill="url(#hot)" />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** A rank or seed (review round 2, option 1 "Numerals", 2026-11-17): just
 *  the number in scoreboard type, no container. Yours glows green;
 *  everyone else's is quiet white, and `off` (outside the playoffs) dims. */
export function OpenBox({ n, mine = false, off = false, size = 30 }: { n: string | number; mine?: boolean; off?: boolean; size?: number }) {
  return (
    <View style={{ minWidth: size, alignItems: 'center', justifyContent: 'center' }}>
      <Text
        style={[styles.numeral, { fontSize: size, lineHeight: Math.round(size * 1.18) }, mine ? styles.numeralMine : off ? { color: OB.dim } : null]}
        numberOfLines={1}>
        {n}
      </Text>
    </View>
  );
}

export function LiveDot({ color = OB.live, size = 7 }: { color?: string; size?: number }) {
  const reduce = useReducedMotion();
  const s = useSharedValue(0);
  useEffect(() => {
    if (reduce) return;
    s.value = withRepeat(withTiming(1, { duration: 1600, easing: Easing.out(Easing.quad) }), -1);
  }, [reduce, s]);
  const ring = useAnimatedStyle(() => ({ transform: [{ scale: 1 + s.value * 1.6 }], opacity: 0.55 * (1 - s.value) }));
  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[StyleSheet.absoluteFill, { borderRadius: size / 2, backgroundColor: color }, ring]} />
      <View style={[StyleSheet.absoluteFill, { borderRadius: size / 2, backgroundColor: color }]} />
    </View>
  );
}

/** Small tracked-out mono label: "WEEK 10 · SUNDAY". */
export function Eyebrow({ children, color = OB.mute, live = false, style }: { children: ReactNode; color?: string; live?: boolean; style?: StyleProp<TextStyle> }) {
  const text = (
    <Text style={[styles.eyebrow, { color }, style]} numberOfLines={1}>
      {typeof children === 'string' ? children.toUpperCase() : children}
    </Text>
  );
  if (!live) return text;
  return (
    <View style={styles.eyebrowRow}>
      <LiveDot />
      {text}
    </View>
  );
}

/** A section's label with a hairline running off it, and an optional
 *  link on the right. */
export function SectionHead({ label, link, onLink }: { label: string; link?: string; onLink?: () => void }) {
  return (
    <View style={styles.secHead}>
      <Text style={styles.secLabel} numberOfLines={1}>
        {label.toUpperCase()}
      </Text>
      <LinearGradient colors={[OB.rim2, 'rgba(255,255,255,0)']} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={styles.secRule} />
      {link ? (
        <Pressable
          hitSlop={8}
          onPress={() => {
            haptics.tap();
            onLink?.();
          }}
          accessibilityRole="link">
          <Text style={styles.secLink}>{link} ›</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** A screen's big uppercase title over its eyebrow. */
export function ObTitle({ kicker, title, subtitle, align = 'left', live = false }: { kicker?: string | null; title: string; subtitle?: string | null; align?: 'left' | 'center'; live?: boolean }) {
  return (
    <View style={[styles.titleBlock, align === 'center' && styles.center]}>
      {kicker ? <Eyebrow live={live} color={live ? OB.mute : OB.lamp}>{kicker}</Eyebrow> : null}
      <Text style={[styles.title, align === 'center' && styles.textCenter]} accessibilityRole="header">
        {title.toUpperCase()}
      </Text>
      {subtitle ? <Text style={[styles.subtitle, align === 'center' && styles.textCenter]}>{subtitle}</Text> : null}
    </View>
  );
}

/** A win-chance bar: green light filling a dark track, a bright head where it ends. */
export function ObWinBar({ percent, height = 4 }: { percent: number; height?: number }) {
  const p = Math.max(2, Math.min(100, percent));
  return (
    <View style={[styles.track, { height, borderRadius: height }]} accessibilityLabel={`${Math.round(percent)} percent to win`}>
      <LinearGradient colors={[lampAt(0.25), OB.lamp]} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={[styles.fill, { width: `${p}%`, borderRadius: height }]} />
      <View style={[styles.head, { left: `${p}%`, width: height + 6, height: height + 6, marginLeft: -(height + 6) / 2, marginTop: -(height + 6) / 2, borderRadius: height + 6 }]} />
    </View>
  );
}

export function Wordmark({ width = 92, color = OB.ink }: { width?: number; color?: string }) {
  const [, , vw, vh] = WORDMARK_VIEWBOX.split(' ').map(Number);
  return (
    <Svg width={width} height={(width * vh) / vw} viewBox={WORDMARK_VIEWBOX} accessibilityLabel="Owners Box">
      {WORDMARK_PATHS.map((d, i) => (
        <Path key={i} d={d} fill={color} />
      ))}
    </Svg>
  );
}

/** The center of the tab bar (option C, "The box button"): the open box,
 *  whose lid lifts and lights the inside when the shortcuts are open. */
export function BoxButtonIcon({ open, width = 26 }: { open: boolean; width?: number }) {
  const reduce = useReducedMotion();
  const t = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    t.value = reduce ? (open ? 1 : 0) : withTiming(open ? 1 : 0, { duration: 320, easing: Easing.out(Easing.back(1.6)) });
  }, [open, reduce, t]);
  const scale = width / 208;
  // At rest the lid sits popped like the intro's; open, it lifts higher
  // and the light inside comes up.
  const lid = useAnimatedStyle(() => ({
    transform: [
      { translateX: (6 + 6 * t.value) * scale },
      { translateY: (-78 - 50 * t.value) * scale },
      { rotate: `${-10 - 10 * t.value}deg` },
    ],
  }));
  const glow = useAnimatedStyle(() => ({ opacity: 0.75 + 0.25 * t.value }));
  const h = width * 1.5;
  return (
    <View style={{ width, height: h }}>
      <Svg width={width} height={h} viewBox="-104 -112 208 312">
        <Polygon points="-90,42 0,84 0,184 -90,142" fill="#1b2027" stroke="#fff" strokeWidth={11} strokeLinejoin="round" />
        <Polygon points="0,84 90,42 90,142 0,184" fill="#0e1115" stroke="#fff" strokeWidth={11} strokeLinejoin="round" />
        <Polygon points="0,0 90,42 0,84 -90,42" fill="none" stroke="#fff" strokeWidth={11} strokeLinejoin="round" />
      </Svg>
      <Animated.View style={[StyleSheet.absoluteFill, glow]} pointerEvents="none">
        <Svg width={width} height={h} viewBox="-104 -112 208 312">
          <Defs>
            <SvgLinear id="boxhole" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#f2ffe9" />
              <Stop offset="0.6" stopColor={OB.lamp} />
              <Stop offset="1" stopColor="#1f9a0a" />
            </SvgLinear>
          </Defs>
          <Polygon points="0,7 76,42 0,77 -76,42" fill="url(#boxhole)" />
        </Svg>
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, lid]} pointerEvents="none">
        <Svg width={width} height={h} viewBox="-104 -112 208 312">
          <Polygon points="0,0 90,42 0,84 -90,42" fill="#1a1e25" stroke="#fff" strokeWidth={11} strokeLinejoin="round" />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** The open box itself, lid lifted and light inside. */
export function Cube({ width = 30 }: { width?: number }) {
  return (
    <Svg width={width} height={width * 1.5} viewBox="-104 -112 208 312">
      <Defs>
        <SvgLinear id="hole" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#f2ffe9" />
          <Stop offset="0.6" stopColor={OB.lamp} />
          <Stop offset="1" stopColor="#1f9a0a" />
        </SvgLinear>
      </Defs>
      <Polygon points="-90,42 0,84 0,184 -90,142" fill="#1b2027" stroke="#fff" strokeWidth={9} strokeLinejoin="round" />
      <Polygon points="0,84 90,42 90,142 0,184" fill="#0e1115" stroke="#fff" strokeWidth={9} strokeLinejoin="round" />
      <Polygon points="0,0 90,42 0,84 -90,42" fill="#2a2f37" stroke="#fff" strokeWidth={9} strokeLinejoin="round" />
      <Polygon points="0,7 76,42 0,77 -76,42" fill="url(#hole)" />
      <Polygon points="0,0 90,42 0,84 -90,42" fill="#1a1e25" stroke="#fff" strokeWidth={9} strokeLinejoin="round" transform="translate(6,-78) rotate(-10 0 42)" />
    </Svg>
  );
}

export const obText = StyleSheet.create({
  num: { fontFamily: OB.display, color: OB.ink, fontVariant: ['tabular-nums'] },
  mono: { fontFamily: Fonts.mono, color: OB.mute, fontSize: 11 },
  name: { fontFamily: Fonts.bodySemiBold, color: OB.ink, fontSize: 14 },
  body: { color: OB.ink2, fontSize: 13.5, lineHeight: 20 },
});

const styles = StyleSheet.create({
  pane: { overflow: 'hidden', backgroundColor: OB.glass, borderWidth: 1, borderColor: OB.rim },
  paneLit: { borderColor: lampAt(0.2), backgroundColor: withAlpha(ObPalette.tile, 0.92) },
  paneBody: { padding: 16 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.985 }] },
  edge: { position: 'absolute', top: 0, height: 1.5, width: '50%' },
  flood: { position: 'absolute', top: -20, left: 0, right: 0, alignItems: 'center' },
  numeral: { fontFamily: OB.displayBlack, color: OB.ink2, textAlign: 'center', fontVariant: ['tabular-nums'] },
  numeralMine: { color: OB.lamp, textShadowColor: lampAt(0.55), textShadowRadius: 12 },
  center: { alignItems: 'center', justifyContent: 'center' },
  ring: { borderWidth: 1, borderColor: OB.rim2 },
  ringLit: { borderWidth: 1.5, borderColor: lampAt(0.7) },
  placeholder: { backgroundColor: 'rgba(255,255,255,0.05)' },
  cellTag: { position: 'absolute', right: -6, bottom: -4, minWidth: 20, height: 18, paddingHorizontal: 4, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: OB.void, borderWidth: 1, borderColor: OB.rim2 },
  cellTagLit: { borderColor: lampAt(0.6) },
  cellTagText: { fontFamily: OB.displayBlack, fontSize: 12, lineHeight: 15, color: OB.ink },
  eyebrow: { fontFamily: Fonts.mono, fontSize: 10.5, letterSpacing: 1.6 },
  eyebrowRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  secHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  secLabel: { fontFamily: Fonts.mono, fontSize: 10.5, letterSpacing: 1.6, color: OB.mute, flexShrink: 0 },
  secRule: { flex: 1, height: 1 },
  secLink: { color: OB.ink2, fontSize: 12.5, fontFamily: Fonts.bodyMedium },
  titleBlock: { gap: 6 },
  textCenter: { textAlign: 'center' },
  title: { fontFamily: OB.displayBlack, fontSize: 44, lineHeight: 50, color: OB.ink, letterSpacing: 0.2, paddingTop: 4 },
  subtitle: { color: OB.ink2, fontSize: 13.5, lineHeight: 19 },
  track: { backgroundColor: 'rgba(255,255,255,0.08)', justifyContent: 'center' },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0 },
  head: { position: 'absolute', top: '50%', backgroundColor: OB.lampHi, shadowColor: OB.lamp, shadowOpacity: 0.9, shadowRadius: 6, shadowOffset: { width: 0, height: 0 } },
});
