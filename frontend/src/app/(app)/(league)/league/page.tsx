import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { getActiveLeagueName, getLeagueHub, getMe, listSeasons, safeLatestSeason, type LeagueHub } from "@/lib/api";
import { LeagueSubNav } from "@/components/nav/LeagueSubNav";
import { NeedsLeagueCard } from "@/components/NeedsLeagueCard";
import { SignInCard } from "@/components/SignInCard";
import { ANTON, ELITE, EliteTitle } from "@/components/elite/Elite";

export const metadata: Metadata = { title: "League — The Weekend" };

/**
 * The League front page (2026-12-09 hub cleanup): the app's League hub
 * on the web, card for card — every section showing your own line from
 * it (GET /seasons/{season}/league-hub). The two cards about right now
 * (Standings, which turns into your playoff game, and Schedule & Scores)
 * run full width; the rest sit two to a row on a phone and three on a
 * laptop, then Survivor as a slim row. The old Teams page this replaced
 * now heads Power Rankings as The Hive.
 */
export default async function LeaguePage() {
  const session = (await cookies()).get("session")?.value;
  const [me, { seasons }, activeLeagueName] = await Promise.all([getMe(session), listSeasons(session), getActiveLeagueName(session)]);
  if (!me) {
    return (
      <div className="flex justify-center py-6">
        <SignInCard />
      </div>
    );
  }
  if (me.active_league_id === null) return <NeedsLeagueCard />;
  const season = safeLatestSeason(seasons);
  const hub: LeagueHub | null = season !== null ? await getLeagueHub(season, session).catch(() => null) : null;
  const playoffs = hub?.playoffs ?? null;

  return (
    <div className="flex flex-col gap-4">
      <LeagueSubNav activeLeagueName={activeLeagueName} />
      <EliteTitle kicker={season !== null ? `The ${season}` : null} title="League" />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 lg:gap-4">
        <HubCard
          wide
          lit
          label={playoffs ? "Playoffs" : "Standings"}
          title={playoffs?.title ?? hub?.standings?.title ?? null}
          detail={playoffs?.detail ?? "The table, playoff picture and What-If"}
          href={playoffs ? "/standings?view=playoffs" : "/standings"}
        />
        <HubCard
          wide
          label="Schedule & Scores"
          title={hub?.schedule?.title ?? null}
          detail={hub?.schedule?.live ? "Live scores and win chances for every game" : "Every week's games, live on game day"}
          href="/schedule"
        />
        <HubCard
          label="Power Rankings"
          title={hub?.power?.title ?? null}
          detail={hub?.power ? `${hub.power.detail} · every team` : "Every team, ranked"}
          href="/power-rankings"
        />
        <HubCard label="Rivalries" title={hub?.rivalries?.title ?? null} detail={hub?.rivalries?.detail ?? "Every rivalry in the league"} href="/rivalries" />
        <HubCard label="Activity" title={hub?.activity?.title ?? null} detail={hub?.activity?.detail ?? "Trades, pickups and polls"} href="/activity" />
        <HubCard label="Analytics" title="Who carried who" detail="Positions, lineups, luck, draft, career" href="/analytics" />
        <HubCard label="History" title={null} detail="Recaps, the Trophy Wall, cards, draft grades" href="/history" />
        <HubCard label="Rules & Scoring" title={hub?.scoring?.[0] ?? null} detail="The rulebook and every stat's value" href="/rules" />
      </div>

      <Link
        href="/survivor"
        className="flex items-center gap-3 rounded-2xl border border-white/10 px-4 py-3.5 transition-colors hover:bg-white/[0.04]"
      >
        <span className="text-[11px] font-extrabold tracking-[2px]" style={{ color: ELITE.green }}>
          SURVIVOR
        </span>
        <span className="flex-1 text-sm" style={{ color: ELITE.soft }}>
          Pick one NFL team a week
        </span>
        <span aria-hidden className="text-lg" style={{ color: ELITE.faint }}>
          ›
        </span>
      </Link>
    </div>
  );
}

function HubCard({
  label,
  title,
  detail,
  href,
  wide = false,
  lit = false,
}: {
  label: string;
  title: string | null;
  detail: string;
  href: string;
  wide?: boolean;
  lit?: boolean;
}) {
  return (
    <Link
      href={href}
      className={`flex min-w-0 flex-col justify-between gap-2 rounded-[20px] border p-4 transition-colors hover:bg-white/[0.03] ${
        wide ? "col-span-2 min-h-[132px] lg:col-span-3" : "min-h-[112px]"
      }`}
      style={{
        background: "rgba(20,26,34,0.9)",
        borderColor: lit ? "rgba(57,255,20,0.5)" : "rgba(255,255,255,0.07)",
        boxShadow: lit ? "0 30px 70px -40px rgba(57,255,20,0.6)" : undefined,
      }}
    >
      <span className="text-[11px] font-extrabold tracking-[1.5px] uppercase" style={{ color: lit ? ELITE.green : ELITE.soft }}>
        {label}
      </span>
      {title && <span className={`${ANTON} wrap-break-word uppercase ${wide ? "text-[30px] leading-[36px]" : "text-[20px] leading-[25px]"}`}>{title}</span>}
      <span className="text-[13px] leading-snug" style={{ color: ELITE.soft }}>
        {detail}
      </span>
    </Link>
  );
}
