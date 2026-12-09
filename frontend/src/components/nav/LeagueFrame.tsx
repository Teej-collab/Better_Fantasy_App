"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, type ReactNode } from "react";
import type { LeagueHub } from "@/lib/api";
import { LEAGUE_SECTIONS, sectionForPath, sectionLine } from "@/lib/leagueSections";
import { LeagueSwitcher } from "@/components/nav/LeagueSwitcher";
import { ELITE } from "@/components/elite/Elite";

// The League section's frame (2026-12-09): on a laptop or desktop, one
// rail down the left with every section and your own line from it, so
// it doubles as the overview — it replaced two rows of nine pill tabs.
// On a phone the rail hides and each page's LeagueSubNav shows a single
// scrolling chip row instead. app/(app)/(league)/layout.tsx renders it
// once for every League page, so moving between them keeps the rail.

const InFrame = createContext(false);

/** True inside the League frame: LeagueSubNav then only shows on phones. */
export function useInLeagueFrame(): boolean {
  return useContext(InFrame);
}

export function LeagueFrame({ hub, activeLeagueName, children }: { hub: LeagueHub | null; activeLeagueName: string | null; children: ReactNode }) {
  const pathname = usePathname();
  const active = sectionForPath(pathname);
  return (
    <InFrame.Provider value={true}>
      <div className="league-frame lg:grid lg:grid-cols-[248px_minmax(0,1fr)] lg:gap-10">
        <aside className="hidden lg:block" aria-label="League sections">
          <nav className="sticky top-24 flex flex-col gap-1">
            {activeLeagueName && (
              <div className="mb-3">
                <LeagueSwitcher activeLeagueName={activeLeagueName} />
              </div>
            )}
            {LEAGUE_SECTIONS.map((s) => {
              const on = s.key === active;
              return (
                <Link
                  key={s.key}
                  href={s.href}
                  aria-current={on ? "page" : undefined}
                  className={`flex flex-col gap-0.5 rounded-2xl px-3.5 py-2.5 transition-colors ${on ? "bg-[rgba(57,255,20,0.08)]" : "hover:bg-white/[0.04]"}`}
                >
                  <span className="text-[15px] font-semibold" style={{ color: on ? ELITE.green : ELITE.cream }}>
                    {s.label}
                  </span>
                  <span className="truncate text-[12.5px]" style={{ color: ELITE.soft }}>
                    {sectionLine(s.key, hub)}
                  </span>
                </Link>
              );
            })}
            <div className="my-3 h-px bg-white/[0.07]" />
            <Link
              href="/survivor"
              className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 px-3.5 py-3 text-[13px] hover:bg-white/[0.04]"
            >
              <span className="flex flex-col gap-0.5">
                <span className="text-[11px] font-extrabold tracking-[2px]" style={{ color: ELITE.green }}>
                  SURVIVOR
                </span>
                <span style={{ color: ELITE.cream }}>Pick one NFL team a week</span>
              </span>
              <span aria-hidden style={{ color: ELITE.soft }}>
                ›
              </span>
            </Link>
          </nav>
        </aside>
        <div className="min-w-0">{children}</div>
      </div>
    </InFrame.Provider>
  );
}
