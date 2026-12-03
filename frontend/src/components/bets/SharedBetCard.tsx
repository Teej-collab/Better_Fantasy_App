"use client";

import { useEffect, useState } from "react";
import { BetCard } from "@/components/bets/BetCard";
import { sharedBet, type Bet } from "@/lib/betsApi";
import { startVisibleInterval } from "@/lib/visibleInterval";

// A bet shared to league chat (messages.bet_id), loaded live so its legs
// keep moving with the games. Once the bettor makes it private again —
// or deletes it — the card says so instead.
const LIVE_REFRESH_MS = 30_000;

export function SharedBetCard({ betId, mine }: { betId: number; mine: boolean }) {
  const [bet, setBet] = useState<Bet | null>(null);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const b = await sharedBet(betId);
        if (!cancelled) {
          setBet(b);
          setGone(false);
        }
      } catch {
        if (!cancelled) setGone(true);
      }
    }
    const first = setTimeout(load, 0);
    const stop = startVisibleInterval(load, LIVE_REFRESH_MS);
    return () => {
      cancelled = true;
      clearTimeout(first);
      stop();
    };
  }, [betId]);

  if (gone) {
    return (
      <div className="rounded-xl border border-dashed border-black/15 px-3 py-2 text-xs text-black/50 dark:border-white/15 dark:text-white/50">
        🎟️ This bet isn&apos;t shared anymore.
      </div>
    );
  }
  if (!bet) {
    return <div className="h-24 w-72 animate-pulse rounded-xl bg-black/5 dark:bg-white/5" aria-label="Loading bet" />;
  }
  // Sized off the viewport, never a percentage of the bubble: the bubble
  // shrinks to fit its content, and on Android Chrome "max-w-full"
  // resolved against that and crushed the legs to a couple letters a
  // line (2026-11 feedback). 85vw is the message row's cap, less padding.
  return (
    <div className="w-[min(20rem,calc(85vw-3rem))] shrink-0">
      <BetCard bet={bet} shared={!mine} />
    </div>
  );
}
