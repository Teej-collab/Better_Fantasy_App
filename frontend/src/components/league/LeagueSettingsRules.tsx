import Link from "next/link";
import type { ReactNode } from "react";
import { getServerOrNull, getScoringCatalogServer, type Me } from "@/lib/api";
import { formatSummary, LEAGUE_TYPES } from "@/lib/leagueFormat";
import { scoringSummary } from "@/lib/scoringDisplay";
import { ELITE } from "@/components/elite/Elite";

type PlayoffSettings = { playoff_team_count: number | null; weeks_per_matchup: number; start_week: number | null };
type MineLeagues = { leagues: { id: number; chug_enabled?: boolean; chug_rule_name?: string | null }[]; active_league_id: number | null };

/**
 * Every league but the original Weekend League (whose written 2026
 * Rulebook is its own) gets its rules from its settings: format,
 * scoring, lineups and waivers, playoffs and any chug house rule. The
 * app's LeagueSettingsRules (mobile/src/components/league/
 * RulesSection.tsx), ported 2026-12-09 — the website used to show every
 * league the Weekend League's rulebook.
 */
export async function LeagueSettingsRules({ me, leagueName, sessionCookie }: { me: Me; leagueName: string | null; sessionCookie: string | undefined }) {
  const [playoffs, scoring, mine] = await Promise.all([
    getServerOrNull<PlayoffSettings>("/league/playoff-settings", sessionCookie),
    getScoringCatalogServer(sessionCookie),
    getServerOrNull<MineLeagues>("/leagues/mine", sessionCookie),
  ]);
  const format = me.league_format ?? null;
  const type = format ? LEAGUE_TYPES.find((t) => t.key === format.league_type) : undefined;
  const active = mine?.leagues.find((l) => l.id === mine.active_league_id);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-2xl font-semibold">League Rules</h2>
        <p className="text-sm" style={{ color: ELITE.soft }}>
          {leagueName ?? "Your league"}
        </p>
      </div>
      {format && (
        <Rule emoji="🏈" title="Format">
          <p className="font-semibold">{formatSummary(format)}</p>
          {type && <p style={{ color: ELITE.soft }}>{type.text}</p>}
          <ul className="list-disc space-y-1 pl-5">
            <li>{format.matchup_type === "points" ? "Standings rank by total points scored." : "Each week you play one opponent; the higher score wins."}</li>
            <li>{format.draft_type === "auction" ? "Auction draft — every team bids from the same budget." : "Snake draft — the order reverses every round."}</li>
          </ul>
        </Rule>
      )}
      <Rule emoji="🧮" title="Scoring">
        <p>{scoring ? `${scoringSummary(scoring).join(" · ")}.` : "Every stat and what it’s worth."}</p>
        <Link href="/rules?tab=scoring" className="font-semibold" style={{ color: ELITE.green }}>
          → See every scoring rule
        </Link>
      </Rule>
      <Rule emoji="📋" title="Lineups & Waivers">
        <ul className="list-disc space-y-1 pl-5">
          <li>Set your lineup before each game kicks off — players lock at their own kickoff.</li>
          <li>Players who just got dropped sit on waivers before anyone can add them. Claims run Wednesday morning.</li>
          <li>Free agents not on waivers can be added right away from Free Agents.</li>
        </ul>
      </Rule>
      {playoffs?.playoff_team_count ? (
        <Rule emoji="🏆" title="Playoffs">
          <p>
            The top {playoffs.playoff_team_count} teams make the playoffs
            {playoffs.start_week ? `, starting in Week ${playoffs.start_week}` : ""}
            {playoffs.weeks_per_matchup > 1 ? `, with ${playoffs.weeks_per_matchup}-week matchups` : ""}.
          </p>
        </Rule>
      ) : null}
      {active?.chug_enabled && (
        <Rule emoji="🍺" title={active.chug_rule_name || "The Weekend Rule"}>
          <p>Each starter who scores 0 or fewer fantasy points earns one chug for their owner, due by Monday Night Football kickoff.</p>
          <Link href="/chug" className="font-semibold" style={{ color: ELITE.green }}>
            → View the Chug Leaderboard
          </Link>
        </Rule>
      )}
      <p className="text-sm" style={{ color: ELITE.soft }}>
        Your commissioner can change these settings in Commissioner Tools.
      </p>
    </div>
  );
}

function Rule({ emoji, title, children }: { emoji: string; title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 rounded-[20px] border border-white/[0.07] bg-[#141a22]/80 p-4 text-sm leading-relaxed">
      <h3 className="text-lg font-bold">
        <span aria-hidden>{emoji}</span> {title}
      </h3>
      {children}
    </section>
  );
}
