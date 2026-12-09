import Link from "next/link";
import { ANTON, ELITE, Hex, initials } from "@/components/elite/Elite";

type HiveTeam = { team_id: number; team_name: string; owner_id: number; owner_name: string };

/**
 * The Hive (2026-12-09 hub cleanup): every team as a cell, lit by power
 * rank, each one opening its roster, plus the invite button. It was the
 * whole Teams page; now it heads Power Rankings, the same as the app,
 * since the Teams list underneath it was the power rankings again.
 */
export function TeamsHive({
  teams,
  rankByTeam,
  photoByOwner,
  myOwnerId,
  leagueId,
}: {
  teams: HiveTeam[];
  rankByTeam: Map<number, number>;
  photoByOwner: Map<number, string>;
  myOwnerId: number | null;
  leagueId: number | null;
}) {
  if (teams.length === 0) return null;
  const ordered = [...teams].sort(
    (a, b) => (rankByTeam.get(a.team_id) ?? 99) - (rankByTeam.get(b.team_id) ?? 99) || a.team_name.localeCompare(b.team_name)
  );
  const third = Math.ceil(teams.length / 3);
  const mine = myOwnerId != null ? teams.find((t) => t.owner_id === myOwnerId) : undefined;
  const cellColor = (teamId: number) => {
    const rank = rankByTeam.get(teamId);
    if (teamId === mine?.team_id) return ELITE.orange;
    if (rank === undefined) return ELITE.grey;
    return rank <= third ? ELITE.green : rank <= 2 * third ? "rgba(57,255,20,.5)" : ELITE.grey;
  };
  // Alternating rows of 4 and 3 interlock into a honeycomb.
  const rows: HiveTeam[][] = [];
  for (let i = 0; i < ordered.length; ) {
    const n = rows.length % 2 === 0 ? 4 : 3;
    rows.push(ordered.slice(i, i + n));
    i += n;
  }
  return (
    <section className="flex flex-col gap-2 rounded-[20px] border border-white/[0.07] bg-[#141a22]/80 p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] font-extrabold tracking-[2px]" style={{ color: ELITE.soft }}>
          THE HIVE · TAP A TEAM FOR ITS ROSTER
        </span>
        {leagueId !== null && (
          <Link
            href={`/leagues?invite=${leagueId}`}
            className="shrink-0 rounded-full border border-white/15 px-3 py-1.5 text-xs font-bold hover:bg-white/[0.05]"
          >
            + Invite friends
          </Link>
        )}
      </div>
      <div className="flex flex-col items-center py-1">
        {rows.map((row, r) => (
          <div key={r} className="flex justify-center gap-1.5" style={{ marginTop: r === 0 ? 0 : -14 }}>
            {row.map((t) => {
              const rank = rankByTeam.get(t.team_id);
              const isMine = t.team_id === mine?.team_id;
              return (
                <Link
                  key={t.team_id}
                  href={`/teams/${t.team_id}`}
                  aria-label={`${t.team_name}, ${t.owner_name}${rank ? `, power rank ${rank}` : ""}${isMine ? ", your team" : ""}`}
                  title={`${t.team_name} · ${t.owner_name}`}
                  className="transition-transform hover:scale-105"
                >
                  <Hex
                    size={68}
                    color={cellColor(t.team_id)}
                    fill={isMine ? "#2a1a0c" : ELITE.cell}
                    glow={isMine}
                    image={photoByOwner.get(t.owner_id)}
                    badge={rank !== undefined ? `#${rank}` : null}
                  >
                    <span className={`${ANTON} text-[20px] text-[#f5f4ec]`}>{initials(t.owner_name)}</span>
                  </Hex>
                </Link>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}
