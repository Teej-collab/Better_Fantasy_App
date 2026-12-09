import type { LeagueHub } from "@/lib/api";

// The League section's pages (2026-12-09 hub cleanup, the same 7 the
// app's League hub has, plus Overview and Analytics): one list for the
// desktop rail (LeagueFrame), the mobile chip row (LeagueSubNav) and the
// front page (/league). Teams lives in Power Rankings now, Scoring in
// Rules, the Scoreboard in Schedule; Awards, Player Cards and Chug are
// History's.

export type LeagueSectionKey =
  | "overview"
  | "standings"
  | "schedule"
  | "powerRankings"
  | "rivalries"
  | "activity"
  | "analytics"
  | "history"
  | "rules";

export type LeagueSection = { key: LeagueSectionKey; label: string; short: string; href: string };

export const LEAGUE_SECTIONS: LeagueSection[] = [
  { key: "overview", label: "Overview", short: "Overview", href: "/league" },
  { key: "standings", label: "Standings & Playoffs", short: "Standings", href: "/standings" },
  { key: "schedule", label: "Schedule & Scores", short: "Schedule", href: "/schedule" },
  { key: "powerRankings", label: "Power Rankings", short: "Power", href: "/power-rankings" },
  { key: "rivalries", label: "Rivalries", short: "Rivalries", href: "/rivalries" },
  { key: "activity", label: "Activity", short: "Activity", href: "/activity" },
  { key: "analytics", label: "Season Analytics", short: "Analytics", href: "/analytics" },
  { key: "history", label: "History", short: "History", href: "/history" },
  { key: "rules", label: "Rules & Scoring", short: "Rules", href: "/rules" },
];

/** Which section a path belongs to (the Trophy Wall, Player Cards and
 *  Chug count as History; /scoring as Rules). */
export function sectionForPath(pathname: string): LeagueSectionKey | null {
  if (pathname === "/league") return "overview";
  if (pathname.startsWith("/standings")) return "standings";
  if (pathname.startsWith("/schedule")) return "schedule";
  if (pathname.startsWith("/power-rankings")) return "powerRankings";
  if (pathname.startsWith("/rivalries")) return "rivalries";
  if (pathname.startsWith("/activity")) return "activity";
  if (pathname.startsWith("/analytics")) return "analytics";
  if (pathname.startsWith("/rules") || pathname.startsWith("/scoring")) return "rules";
  if (pathname.startsWith("/history") || pathname.startsWith("/players") || pathname.startsWith("/chug") || /^\/seasons\/\d+\/(awards|draft)/.test(pathname)) {
    return "history";
  }
  return null;
}

/** Your own line from each section, the app hub's wording. */
export function sectionLine(key: LeagueSectionKey, hub: LeagueHub | null): string {
  switch (key) {
    case "overview":
      return "Your league at a glance";
    case "standings":
      return hub?.playoffs?.title ?? hub?.standings?.title ?? "The table, playoff picture and What-If";
    case "schedule":
      return hub?.schedule?.title ?? "Every week's games";
    case "powerRankings":
      return hub?.power?.title ? `${hub.power.title} · ${hub.power.detail ?? ""}`.replace(/ · $/, "") : "Every team, ranked";
    case "rivalries":
      return hub?.rivalries?.title ? `${hub.rivalries.title} · ${hub.rivalries.detail ?? ""}` : (hub?.rivalries?.detail ?? "Every rivalry in the league");
    case "activity":
      return hub?.activity?.title ?? "Trades, pickups and polls";
    case "analytics":
      return "Who carried who";
    case "history":
      return "Recaps, Trophy Wall, cards";
    case "rules":
      return hub?.scoring?.length ? hub.scoring.slice(0, 2).join(" · ") : "The rulebook and every stat's value";
  }
}
