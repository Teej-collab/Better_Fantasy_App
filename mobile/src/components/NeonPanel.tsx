import { LinearGradient } from 'expo-linear-gradient';
import { SKIA_RING_OFF } from '@/lib/motion';
import { useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  makeMutable,
  useAnimatedStyle,
  useReducedMotion,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import { ObPane } from '@/components/ob/Ob';
import { Colors, OwnersBox, Radius } from '@/constants/theme';
import { ringColorFor, ringColorsFor, useAppearance } from '@/lib/appearance';
import { useScreenFocused } from '@/lib/screenFocus';
import { hasSkia } from '@/lib/skia';

const RING_WIDTH = 1.5;
// One lap of the light. Slower than the old 5 s turn, which read as busy.
const ROTATION_MS = 7000;
// The sweeping gradient is drawn once at this size and scaled up to
// cover the card. expo-linear-gradient paints its gradient as a CPU
// bitmap the size of its view; sized to the card's diagonal, a tall card
// (a Views table) needed a bitmap too big for iOS to allocate and
// crashed, and every card's repaint kept the main thread busy enough to
// make scrolling stutter. A small bitmap scaled on the GPU looks the same.
const GRADIENT_SIZE = 128;

// One rotation shared by every panel, like the web's single
// --panel-border-angle timeline (frontend/src/app/globals.css, the
// 2026-09 battery pass): ten cards on Home still run one animation.
// It runs only while at least one panel is on a screen you're looking
// at: with every panel on a hidden tab or under another screen (Chat,
// the Lounge), it stops, and it carries on from the same angle when a
// panel comes back into view.
const rotation = makeMutable(0);
let spinning = 0;
function startSpinning() {
  spinning += 1;
  if (spinning > 1) return;
  const from = rotation.value % 360;
  rotation.value = from;
  rotation.value = withRepeat(withTiming(from + 360, { duration: ROTATION_MS, easing: Easing.linear }), -1, false);
}
function stopSpinning() {
  spinning -= 1;
  if (spinning === 0) cancelAnimation(rotation);
}

type Props = {
  children: ReactNode;
  // This card's section color (constants/theme.ts SectionColors). Only
  // shows in the Cosmic theme; Calm rings use the owner's ring color
  // (lib/appearance.ts ringColorFor).
  color?: string;
  // A ring of its own that always applies — the Your Week card's color
  // (Settings > Your Week Card Color), one color or Multi's several.
  ring?: string | string[];
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  radius?: number;
};

// The web's .neon-panel: a dark card with a bright segment of its
// section color sweeping around the border. Here, a gradient that
// rotates behind a card inset by the ring width, clipped to the rounded
// shape. With Reduce Motion on, the ring holds still.
export function NeonPanel(props: Props) {
  if (OwnersBox) return <NeonPanelOb {...props} />;
  return <NeonPanelClassic {...props} />;
}

// Owners Box: smoked glass, no ring. A card given its own ring (the Your
// Week card) is the lit one, lit in that color. Picking a Border
// Animation color brings the moving ring back on every panel (2026-11-23).
function NeonPanelOb(props: Props) {
  const appearance = useAppearance();
  const radius = (props.radius ?? Radius.lg) + 4;
  if (appearance.ringChosen && !props.ring) return <NeonPanelClassic {...props} radius={radius} />;
  return (
    <ObPane lit={!!props.ring} light={Array.isArray(props.ring) ? props.ring[0] : props.ring} style={props.style} contentStyle={props.contentStyle} radius={radius}>
      {props.children}
    </ObPane>
  );
}

function NeonPanelClassic({ children, color: sectionColor, ring, style, contentStyle, radius = Radius.lg }: Props) {
  const appearance = useAppearance();
  // Multi: the whole ring sweeps through every color instead of one bright
  // segment fading out.
  const multi = Array.isArray(ring) ? ring : ring ? null : ringColorsFor(appearance, sectionColor);
  const color = typeof ring === 'string' ? ring : multi ? multi[0] : ringColorFor(appearance, sectionColor);
  type Stops<T> = readonly [T, T, ...T[]];
  const gradient: { colors: Stops<string>; locations: Stops<number> } = multi
    ? {
        colors: [multi[0], ...multi.slice(1), multi[0]] as unknown as Stops<string>,
        locations: [...multi, multi[0]].map((_, i) => i / multi.length) as unknown as Stops<number>,
      }
    : { colors: [color, `${color}00`, `${color}00`], locations: [0, 0.3, 1] };
  const systemReduced = useReducedMotion();
  const reduceMotion = systemReduced || appearance.reducedMotion;
  const [size, setSize] = useState(0);
  const focused = useScreenFocused();
  useEffect(() => {
    if (reduceMotion || !focused) return;
    startSpinning();
    return stopSpinning;
  }, [reduceMotion, focused]);

  const scale = size / GRADIENT_SIZE;
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${rotation.value}deg` }, { scale }] }), [scale]);

  function onLayout(e: LayoutChangeEvent) {
    const { width, height } = e.nativeEvent.layout;
    // Big enough that the rotating square always covers the corners.
    setSize(Math.ceil(Math.hypot(width, height)));
  }

  // Android draws the ring with plain native views (rotating gradient)
  // instead of two Skia canvases per card: a dozen animated Skia surfaces
  // scrolling together stuttered on a Pixel 10 Pro (2026-12-09).
  if (hasSkia && !SKIA_RING_OFF) {
    // Real light on build 10 on (NeonPanelSkia.tsx). Required here, not
    // imported: older builds have no Skia to load.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { NeonPanelSkia } = require('@/components/NeonPanelSkia') as typeof import('@/components/NeonPanelSkia');
    return (
      <NeonPanelSkia
        colors={gradient.colors}
        locations={gradient.locations}
        multi={!!multi}
        color={color}
        rotation={rotation}
        still={reduceMotion}
        glow={appearance.glow}
        radius={radius}
        style={style}
        contentStyle={contentStyle}>
        {children}
      </NeonPanelSkia>
    );
  }

  // The glow lives on its own still layer behind the card, not on the
  // view holding the spinning ring: iOS re-renders a shadow whenever
  // anything inside its layer changes, which made every card recompute
  // its glow on every frame and scrolling stutter.
  return (
    <View style={style}>
      <View
        pointerEvents="none"
        style={[styles.glow, { shadowColor: color, shadowOpacity: appearance.glow, borderRadius: radius }]}
      />
      <View style={[styles.clip, { borderRadius: radius }]} onLayout={onLayout}>
        <View style={[StyleSheet.absoluteFill, styles.ringBase, { borderRadius: radius }]} />
        {size > 0 && (
          <Animated.View
            pointerEvents="none"
            style={[styles.spinner, reduceMotion ? { transform: [{ rotate: '225deg' }, { scale }] } : spin]}>
            <LinearGradient
              colors={gradient.colors}
              locations={gradient.locations}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
              style={StyleSheet.absoluteFill}
            />
          </Animated.View>
        )}
        <View style={[styles.content, { borderRadius: radius - RING_WIDTH }, contentStyle]}>{children}</View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  glow: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    // A solid fill gives iOS an opaque shape to cast the glow from.
    backgroundColor: Colors.surface,
    shadowOpacity: 0.28,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 0 },
  },
  clip: { overflow: 'hidden', padding: RING_WIDTH },
  ringBase: { backgroundColor: Colors.border },
  spinner: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: GRADIENT_SIZE,
    height: GRADIENT_SIZE,
    marginLeft: -GRADIENT_SIZE / 2,
    marginTop: -GRADIENT_SIZE / 2,
  },
  content: { backgroundColor: Colors.surface, padding: 16 },
});
