import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';

import { ANTON, Elite, EliteCard } from '@/components/elite/Elite';
import { Text } from '@/components/Text';
import { Fonts } from '@/constants/theme';
import { haptics } from '@/lib/haptics';

// Shared pieces for the Season Analytics screens (2026-12-07, canvas
// "Season Analytics Mockups"). Green is the only light; below-average
// reads as dim white, never red.

export const GREEN = Elite.green;
export const DIM_BAR = 'rgba(255,255,255,0.34)';

// Chart series colors (2026-12-07, "Broadcast" from the canvas's chart
// color options): green leads (RB, the draft); cyan and pink are the
// second and third series. Picked over two greys, which read as "one of
// these is switched off" (Niko), and kept apart for red-green color
// blind eyes (orange and amber blur into the green).
export const SERIES = { one: GREEN, two: '#22d3ee', three: '#ff5fa2', none: 'rgba(255,255,255,0.14)' } as const;
export const FLEX_COLORS: Record<string, string> = { RB: SERIES.one, TE: SERIES.two, WR: SERIES.three, QB: '#ffffff' };

export const fmt1 = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;
export function ordinal(n: number): string {
  const t = n % 100;
  if (t >= 11 && t <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
}
export const record = (r: { wins: number; losses: number; ties?: number } | null | undefined) =>
  r ? `${r.wins}–${r.losses}${r.ties ? `–${r.ties}` : ''}` : '—';

export const POSITION_WORDS: Record<string, string> = {
  QB: 'quarterbacks',
  RB: 'running backs',
  WR: 'receivers',
  TE: 'tight ends',
  K: 'kickers',
  DEF: 'defenses',
  DL: 'linemen',
  LB: 'linebackers',
  DB: 'defensive backs',
};

export function Kicker({ children, lit = false }: { children: ReactNode; lit?: boolean }) {
  return <Text style={[styles.kicker, lit && { color: GREEN }]}>{children}</Text>;
}

// Display text's line height (2026-12-07, Niko's "RB" lost its top):
// the classic looks' Anton runs taller than Owners Box's Big Shoulders,
// so a line height at the font size clipped the tops of the letters.
export const tall = (size: number) => Math.round(size * 1.22);

/** A big display number. `fit` shrinks it to one line — only where the
 *  box has a real width (inside a column), never as a row's sibling:
 *  there it measured as nothing and the number vanished. */
export function Big({ children, size = 40, lit = false, fit = false, style }: { children: ReactNode; size?: number; lit?: boolean; fit?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.bigWrap, style]}>
      <Text
        style={[styles.big, { fontSize: size, lineHeight: tall(size) }, lit && styles.lit]}
        {...(fit ? { numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.6 } : {})}>
        {children}
      </Text>
    </View>
  );
}

export function Body({ children, small = false }: { children: ReactNode; small?: boolean }) {
  return <Text style={small ? styles.small : styles.body}>{children}</Text>;
}

export function Mono({ children, dim = false, lit = false, size = 12 }: { children: ReactNode; dim?: boolean; lit?: boolean; size?: number }) {
  return <Text style={[styles.mono, { fontSize: size }, dim && { color: Elite.soft }, lit && { color: GREEN }]}>{children}</Text>;
}

export function Section({ title, aside, lit = false, children }: { title: string; aside?: string; lit?: boolean; children: ReactNode }) {
  return (
    <EliteCard tone={lit ? 'green' : 'plain'} style={styles.section}>
      <View style={styles.sectionHead}>
        <Text style={styles.sectionTitle} accessibilityRole="header">
          {title.toUpperCase()}
        </Text>
        {aside ? <Kicker>{aside}</Kicker> : null}
      </View>
      {children}
    </EliteCard>
  );
}

export function Sub({ children, lit = false, style }: { children: ReactNode; lit?: boolean; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.sub, lit && styles.subLit, style]}>{children}</View>;
}

export function Chip({ children, lit = false }: { children: ReactNode; lit?: boolean }) {
  return (
    <View style={[styles.chip, lit && styles.chipLit]}>
      <Text style={[styles.chipText, lit && styles.chipTextLit]}>{children}</Text>
    </View>
  );
}

/** A bar either side of a center line: right and green above zero, left
 *  and dim below. `max` is the largest absolute value on the chart. */
export function Diverging({ value, max, height = 10 }: { value: number; max: number; height?: number }) {
  const w = `${(Math.min(Math.abs(value), max) / (max || 1)) * 50}%` as DimensionValue;
  return (
    <View style={[styles.track, { height }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={styles.center} />
      <View style={[styles.fill, { height, width: w, borderRadius: height / 2 }, value >= 0 ? { left: '50%', backgroundColor: GREEN } : { right: '50%', backgroundColor: DIM_BAR }]} />
    </View>
  );
}

/** A single bar from the left, `pct` 0–100. */
export function Meter({ pct, lit = true, height = 8 }: { pct: number; lit?: boolean; height?: number }) {
  return (
    <View style={[styles.meter, { height, borderRadius: height / 2 }]}>
      <View style={{ width: `${Math.max(0, Math.min(100, pct))}%`, height, borderRadius: height / 2, backgroundColor: lit ? GREEN : 'rgba(255,255,255,0.55)' }} />
    </View>
  );
}

/** Segments that add to 100%. */
export function Stacked({ parts, height = 24 }: { parts: { value: number; color: string }[]; height?: number }) {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  return (
    <View style={[styles.stack, { height }]}>
      {parts
        .filter((p) => p.value > 0)
        .map((p, i) => (
          <View key={i} style={{ flex: p.value / total, backgroundColor: p.color }} />
        ))}
    </View>
  );
}

export function Swatch({ color }: { color: string }) {
  return <View style={[styles.swatch, { backgroundColor: color }]} />;
}

/** Horizontal picker of names; the picked one lit. */
export function Picker<T extends string | number>({ items, value, onChange, label }: { items: { key: T; label: string; dashed?: boolean }[]; value: T | null; onChange: (k: T) => void; label: string }) {
  return (
    <View style={styles.pickerWrap}>
      <Kicker>{label}</Kicker>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.picker}>
        {items.map((it) => {
          const on = it.key === value;
          return (
            <Pressable
              key={String(it.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              onPress={() => {
                haptics.select();
                onChange(it.key);
              }}
              style={[styles.pick, it.dashed && styles.pickDashed, on && styles.pickOn]}>
              <Text style={[styles.pickText, on && styles.pickTextOn]}>{it.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

export const kit = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  grid2: { flexDirection: 'row', gap: 8 },
  half: { flex: 1 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.12)', paddingTop: 12 },
  name: { color: Elite.cream, fontSize: 14, fontWeight: '600' },
  nameLit: { color: GREEN },
  posLabel: { fontFamily: ANTON, color: Elite.cream, fontSize: 20, lineHeight: 25 },
});

const styles = StyleSheet.create({
  kicker: { fontFamily: Fonts.mono, fontSize: 11, letterSpacing: 1.6, textTransform: 'uppercase', color: Elite.soft },
  bigWrap: { flexShrink: 0, maxWidth: '100%' },
  big: { fontFamily: ANTON, color: Elite.cream },
  lit: { color: GREEN, textShadowColor: 'rgba(57,255,20,0.45)', textShadowRadius: 18 },
  body: { color: 'rgba(245,244,236,0.82)', fontSize: 14, lineHeight: 20 },
  small: { color: Elite.soft, fontSize: 12, lineHeight: 17 },
  mono: { fontFamily: Fonts.mono, color: Elite.cream },
  section: { padding: 18, gap: 12 },
  sectionHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  sectionTitle: { fontFamily: ANTON, color: Elite.cream, fontSize: 22, lineHeight: 28, flexShrink: 1 },
  sub: { flex: 1, backgroundColor: 'rgba(255,255,255,0.04)', borderRadius: 14, padding: 12, gap: 3, borderWidth: 1, borderColor: 'transparent' },
  subLit: { borderColor: 'rgba(57,255,20,0.4)' },
  chip: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4, backgroundColor: 'rgba(255,255,255,0.12)' },
  chipLit: { backgroundColor: GREEN },
  chipText: { fontFamily: Fonts.mono, fontSize: 11, color: Elite.cream },
  chipTextLit: { color: '#06110a' },
  track: { flex: 1, position: 'relative', justifyContent: 'center' },
  center: { position: 'absolute', left: '50%', top: -4, bottom: -4, width: StyleSheet.hairlineWidth * 2, backgroundColor: 'rgba(255,255,255,0.3)' },
  fill: { position: 'absolute' },
  meter: { flexGrow: 1, flexShrink: 1, alignSelf: 'stretch', backgroundColor: 'rgba(255,255,255,0.08)', overflow: 'hidden' },
  stack: { flexDirection: 'row', borderRadius: 8, overflow: 'hidden', gap: 2 },
  swatch: { width: 10, height: 10, borderRadius: 3 },
  pickerWrap: { gap: 8 },
  picker: { gap: 6 },
  pick: { minHeight: 40, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)', justifyContent: 'center' },
  pickDashed: { borderStyle: 'dashed' },
  pickOn: { backgroundColor: GREEN, borderColor: GREEN },
  pickText: { color: 'rgba(245,244,236,0.8)', fontSize: 13, fontWeight: '600' },
  pickTextOn: { color: '#06110a' },
});
