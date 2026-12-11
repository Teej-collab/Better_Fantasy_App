import { Platform } from 'react-native';

/**
 * Android draws each card's moving border ring with the native-view
 * renderer (a rotating gradient, NeonPanel.tsx) instead of Skia
 * (2026-12-09: Home stuttered on a Pixel 10 Pro). Every card had two
 * Skia canvases, about two dozen on Home, and on Android each is its own
 * GPU surface re-composited every frame while scrolling; iOS composites
 * Skia's Metal layers cheaply, so iPhones keep the Skia ring. The motion
 * stays on both.
 */
export const SKIA_RING_OFF = Platform.OS === 'android';

/**
 * Android holds the honeycomb background still (2026-12-10: a slight lag
 * was still there on a Pixel after the ring change above). Its lights
 * are 3–5 big see-through circles plus a full-screen sheet of plates,
 * all moving every frame, so the whole screen re-composites 60 times a
 * second even when nothing else changes. Android gets the same picture,
 * frozen; iPhones keep the motion.
 */
export const BACKGROUND_STILL = Platform.OS === 'android';
