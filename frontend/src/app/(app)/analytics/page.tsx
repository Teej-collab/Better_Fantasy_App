import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";

import { CareerView } from "@/components/analytics/CareerView";
import { PickerLinks } from "@/components/analytics/kit";
import { AwardsView, LeagueView, LineupsView, LuckView } from "@/components/analytics/LeagueViews";
import { BuildView, TeamView } from "@/components/analytics/TeamViews";
import { EliteSeasonChips, EliteTitle } from "@/components/elite/Elite";
import { LeagueSubNav } from "@/components/nav/LeagueSubNav";
import { NeedsLeagueCard } from "@/components/NeedsLeagueCard";
import { SignInCard } from "@/components/SignInCard";
import {
  awardsHrefFor,
  getActiveLeagueName,
  getCareerAnalytics,
  getMe,
  getSeasonAnalytics,
  listSeasons,
  safeLatestSeason,
} from "@/lib/api";

export const metadata: Metadata = { title: "Season Analytics — The Weekend" };

const TABS = [
  { key: "team", label: "Team" },
  { key: "build", label: "Build" },
  { key: "league", label: "League" },
  { key: "lineups", label: "Lineups" },
  { key: "luck", label: "Luck" },
  { key: "awards", label: "Awards" },
  { key: "career", label: "Career" },
] as const;
type Tab = (typeof TABS)[number]["key"];

function hrefFor(params: { tab: Tab; season?: number | null; team?: number | null; owner?: number | null }): string {
  const q = new URLSearchParams({ tab: params.tab });
  if (params.season) q.set("season", String(params.season));
  if (params.team) q.set("team", String(params.team));
  if (params.owner) q.set("owner", String(params.owner));
  return `/analytics?${q.toString()}`;
}

// Season Analytics (2026-12-07): every team's season, league-wide and
// live all season. URL-driven like Power Rankings: ?tab=, ?season=,
// ?team= (Team/Build) and ?owner= (Career).
export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; season?: string; team?: string; owner?: string }>;
}) {
  const cookieStore = await cookies();
  const session = cookieStore.get("session")?.value;
  const [me, activeLeagueName, { seasons }, raw] = await Promise.all([getMe(session), getActiveLeagueName(session), listSeasons(session), searchParams]);
  if (!me) {
    return (
      <div className="flex justify-center py-6">
        <SignInCard />
      </div>
    );
  }
  if (me.active_league_id === null) return <NeedsLeagueCard />;

  const tab: Tab = TABS.find((t) => t.key === raw.tab)?.key ?? "team";
  const latest = safeLatestSeason(seasons);
  const season = raw.season ? Number(raw.season) : latest;
  const career = tab === "career" ? await getCareerAnalytics(session) : null;
  const data = tab !== "career" && season !== null ? await getSeasonAnalytics(season, session) : null;

  const myTeam = data?.teams.find((t) => t.owner_id === me.owner_id) ?? null;
  const teams = data
    ? [...data.teams].sort((a, b) =>
        a.team_id === myTeam?.team_id ? -1 : b.team_id === myTeam?.team_id ? 1 : (a.ranks.points_for ?? 99) - (b.ranks.points_for ?? 99),
      )
    : [];
  const team = teams.find((t) => String(t.team_id) === raw.team) ?? myTeam ?? teams[0] ?? null;

  return (
    <div className="flex w-full min-w-0 flex-col gap-5 text-[#f5f4ec]">
      <LeagueSubNav active="analytics" awardsHref={awardsHrefFor(latest)} activeLeagueName={activeLeagueName} />
      <EliteTitle kicker={tab === "career" ? "Every season" : season ? `The ${season}` : null} title="Season Analytics" />

      <nav aria-label="Analytics views" className="flex gap-1 overflow-x-auto rounded-full border border-white/[0.08] bg-white/[0.04] p-1">
        {TABS.map((t) => {
          const on = t.key === tab;
          return (
            <Link
              key={t.key}
              href={hrefFor({ tab: t.key, season, team: t.key === "team" || t.key === "build" ? team?.team_id : null })}
              aria-current={on ? "page" : undefined}
              className={`flex min-h-10 shrink-0 items-center rounded-full px-4 text-[13px] font-semibold transition-colors sm:flex-1 sm:justify-center ${on ? "bg-white text-[#0d1016]" : "text-[#f5f4ec]/65 hover:text-[#f5f4ec]"}`}
            >
              {t.label}
            </Link>
          );
        })}
      </nav>

      {tab !== "career" && seasons.length > 1 && (
        <EliteSeasonChips seasons={seasons} activeSeason={season} hrefFor={(s) => hrefFor({ tab, season: s })} />
      )}

      {tab === "career" ? (
        career ? (
          <CareerView data={career} ownerId={raw.owner ? Number(raw.owner) : me.owner_id} hrefFor={(o) => hrefFor({ tab: "career", owner: o })} />
        ) : (
          <p className="text-sm text-white/60">Couldn’t load the league’s career numbers.</p>
        )
      ) : !data ? (
        <p className="text-sm text-white/60">Couldn’t load this season’s analytics.</p>
      ) : !data.weeks.length ? (
        <p className="text-sm text-white/60">{`No finished weeks in ${season} yet. The analytics fill in as each week goes final.`}</p>
      ) : (
        <>
          {(tab === "team" || tab === "build") && team && (
            <PickerLinks
              label="Pick any team"
              items={teams.map((t) => ({ key: t.team_id, label: t.owner_name ?? t.team_name, href: hrefFor({ tab, season, team: t.team_id }) }))}
              active={team.team_id}
            />
          )}
          {tab === "team" && team && <TeamView data={data} team={team} isMe={team.team_id === myTeam?.team_id} />}
          {tab === "build" && team && <BuildView data={data} team={team} isMe={team.team_id === myTeam?.team_id} />}
          {tab === "league" && <LeagueView data={data} myTeamId={myTeam?.team_id ?? null} teamHref={(id) => hrefFor({ tab: "team", season, team: id })} />}
          {tab === "lineups" && <LineupsView data={data} myTeamId={myTeam?.team_id ?? null} />}
          {tab === "luck" && <LuckView data={data} myTeamId={myTeam?.team_id ?? null} />}
          {tab === "awards" && <AwardsView data={data} myTeamId={myTeam?.team_id ?? null} />}
          <p className="text-center text-[11px] text-white/50">{`Regular season, weeks ${data.weeks[0]}–${data.weeks.at(-1)}. Updates as each week goes final.`}</p>
        </>
      )}
    </div>
  );
}
