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
