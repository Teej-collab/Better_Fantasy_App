"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import type { DestinationKey } from "@/lib/navDestinations";
import { LEAGUE_SECTIONS, sectionForPath } from "@/lib/leagueSections";
import { LeagueSwitcher } from "@/components/nav/LeagueSwitcher";
import { ELITE } from "@/components/elite/Elite";
import { useInLeagueFrame } from "@/components/nav/LeagueFrame";

export type LeagueTab = Exclude<DestinationKey, "team" | "home" | "matchups" | "chat" | "keepers" | "freeAgents" | "warRoom">;

/**
 * The League section's phone navigation (2026-12-09 hub cleanup): "‹
 * League" back to the front page and ONE scrolling row of section chips,
 * the current one lit and scrolled into view — it replaced two rows of
 * nine pill tabs that squeezed every label. Inside the League frame
 * (app/(app)/(league)/layout.tsx) a laptop or desktop has the rail
 * instead, so this hides there; on pages outside it (the Trophy Wall,
 * Player Cards, Chug, the draft board) it shows at every width.
 *
 * `active` and `awardsHref` are kept for the pages that pass them; the
 * current section now comes from the path (lib/leagueSections.ts).
 */
export function LeagueSubNav({
  activeLeagueName,
}: {
  active?: LeagueTab;
  awardsHref?: string;
  activeLeagueName?: string | null;
}) {
  const pathname = usePathname();
  const inFrame = useInLeagueFrame();
  const current = sectionForPath(pathname);
  const row = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = row.current?.querySelector<HTMLElement>('[aria-current="page"]');
    // Scroll only the chip row, never the page.
    if (el && row.current) row.current.scrollLeft = el.offsetLeft - row.current.clientWidth / 2 + el.clientWidth / 2;
  }, [pathname]);

  return (
    <div className={`mb-2 flex flex-col gap-3 ${inFrame ? "lg:hidden" : ""}`}>
      <div className="flex items-center justify-between gap-2">
        {current !== "overview" ? (
          <Link href="/league" className="text-sm font-medium" style={{ color: ELITE.soft }}>
            ‹ League
          </Link>
        ) : (
          <span />
        )}
        {activeLeagueName && <LeagueSwitcher activeLeagueName={activeLeagueName} />}
      </div>
      {current !== "overview" && (
      <nav
        ref={row}
        aria-label="League sections"
        className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden"
      >
        {LEAGUE_SECTIONS.map((s) => {
          const on = s.key === current;
          return (
            <Link
              key={s.key}
              href={s.href}
              aria-current={on ? "page" : undefined}
              className="shrink-0 rounded-full border px-3.5 py-2 text-[13px] font-semibold whitespace-nowrap transition-colors"
              style={
                on
                  ? { background: ELITE.cream, color: "#0b0d10", borderColor: ELITE.cream }
                  : { color: "rgba(245,244,236,0.8)", borderColor: "rgba(255,255,255,0.12)" }
              }
            >
              {s.label}
            </Link>
          );
        })}
      </nav>
      )}
    </div>
  );
}
