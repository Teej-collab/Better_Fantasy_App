import { requireOptionalNativeModule } from 'expo';

// Several files in one share (2026-12-01, modules/weekend-share): the
// scenario cards arrive in Messages as one photo stack to swipe through.
// Only in app builds made since then; an over-the-air update also reaches
// older builds, which don't have it, so it's null there and the share
// sheet sends a link instead.
type WeekendShare = { shareFiles(paths: string[]): Promise<boolean> };

export const multiShare = requireOptionalNativeModule<WeekendShare>('WeekendShare');
