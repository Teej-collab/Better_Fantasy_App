import { cookies } from "next/headers";
import { LeagueFrame } from "@/components/nav/LeagueFrame";
import { getActiveLeagueName, getLeagueHub, getMe, listSeasons, safeLatestSeason, type LeagueHub } from "@/lib/api";

/**
 * Every League page (Overview, Standings & Playoffs, Schedule & Scores,
 * Power Rankings, Rivalries, Activity, Season Analytics, History, Rules &
 * Scoring) shares this frame (2026-12-09): the desktop rail with your
 * line from each section, loaded once here in a single request
 * (GET /seasons/{season}/league-hub) and kept while you move between
 * them. A route group, so none of their URLs changed. Signed out or
 * without a league, the pages show their own sign-in/join cards and the
 * rail just has no lines.
 */
export default async function LeagueLayout({ children }: { children: React.ReactNode }) {
  const session = (await cookies()).get("session")?.value;
  const [me, { seasons }, activeLeagueName] = await Promise.all([
    getMe(session).catch(() => null),
    listSeasons(session).catch(() => ({ seasons: [] as number[] })),
    getActiveLeagueName(session).catch(() => null),
  ]);
  const season = safeLatestSeason(seasons);
  let hub: LeagueHub | null = null;
  if (me?.active_league_id != null && season !== null) {
    hub = await getLeagueHub(season, session).catch(() => null);
  }
  return (
    <LeagueFrame hub={hub} activeLeagueName={me ? activeLeagueName : null}>
      {children}
    </LeagueFrame>
  );
}
