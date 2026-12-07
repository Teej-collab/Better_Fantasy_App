import { ANTON, ELITE, EliteCard } from "@/components/elite/Elite";
import type { CareerAnalytics } from "@/lib/analyticsTypes";

import { Big, Body, Chip, Diverging, Kicker, Mono, ordinal, PickerLinks, record, Section, signed, Sub } from "./kit";

/** Every manager across every season: mirrors mobile CareerTab. */
export function CareerView({ data, ownerId, hrefFor }: { data: CareerAnalytics; ownerId: number | null; hrefFor: (ownerId: number) => string }) {
  const managers = data.managers;
  if (!managers.length) return <Body>No finished seasons yet.</Body>;
  const latest = Math.max(...managers.flatMap((m) => m.seasons.map((s) => s.season)));
  const current = managers.filter((m) => m.seasons.some((s) => s.season === latest));
  const former = managers.filter((m) => !m.seasons.some((s) => s.season === latest));
  const ordered = [...current, ...former];
  const m = ordered.find((x) => x.owner_id === ownerId) ?? ordered[0];
  const isFormer = former.includes(m);
  const h2hMax = Math.max(1, ...m.head_to_head.map((h) => Math.abs(h.wins - h.losses)));

  return (
    <div className="flex flex-col gap-4">
      <PickerLinks
        label="Every manager, every season"
        items={ordered.map((x) => ({ key: x.owner_id, label: x.name ?? `Owner ${x.owner_id}`, href: hrefFor(x.owner_id), dashed: former.includes(x) }))}
        active={m.owner_id}
      />
      <div className="flex flex-col gap-1.5">
        <Kicker>{`${isFormer ? "Former manager" : "Manager"} · career`}</Kicker>
        <h2 className={`${ANTON} text-5xl leading-none uppercase sm:text-7xl`}>{m.name}</h2>
        <div className="flex flex-wrap items-center gap-2 text-sm" style={{ color: "rgba(245,244,236,.8)" }}>
          <span>{`${m.seasons.length} ${m.seasons.length === 1 ? "season" : "seasons"} · ${record(m.record)} regular season`}</span>
          <Chip lit={m.titles > 0}>{m.titles ? `${m.titles} ${m.titles === 1 ? "title" : "titles"}` : "No titles yet"}</Chip>
        </div>
      </div>

      <EliteCard tone="green" className="grid grid-cols-2 gap-5 p-5 md:grid-cols-5">
        <div><Kicker lit>vs everyone</Kicker><Big size={36}>{m.all_play_pct !== null ? `${m.all_play_pct.toFixed(1)}%` : "—"}</Big><Body small>all-play, career</Body></div>
        <div><Kicker>Per game</Kicker><Big size={36}>{m.points_per_game?.toFixed(1) ?? "—"}</Big><Body small>points, regular season</Body></div>
        <div><Kicker>Lineup IQ</Kicker><Big size={36}>{m.avg_efficiency !== null ? `${m.avg_efficiency.toFixed(1)}%` : "—"}</Big><Body small>career average</Body></div>
        <div><Kicker>Career luck</Kicker><Big size={36}>{m.career_luck !== null ? signed(m.career_luck) : "—"}</Big><Body small>wins vs what the points earned</Body></div>
        <div><Kicker>Usually carried by</Kicker><Big size={36} lit>{m.usually_carried_by ?? "—"}</Big></div>
      </EliteCard>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Season by season" aside="finish">
          {[...m.seasons].reverse().map((s) => (
            <div
              key={s.season}
              className="flex flex-col gap-2 rounded-[14px] border p-3"
              style={s.champion ? { background: "rgba(57,255,20,.08)", borderColor: "rgba(57,255,20,.45)" } : { background: "rgba(255,255,255,.04)", borderColor: "transparent" }}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className={`${ANTON} text-2xl`}>{s.season}</span>
                  <Body small>{s.team_name}</Body>
                </div>
                <Chip lit={s.champion}>{s.champion ? "Champion" : s.finish ? `${ordinal(s.finish)} place` : "In progress"}</Chip>
              </div>
              <div className="grid grid-cols-4 gap-2">
                <div><Kicker>Record</Kicker><Mono>{record(s.record)}</Mono></div>
                <div><Kicker>Points</Kicker><Mono>{s.points_rank ? `#${s.points_rank}` : "—"}</Mono></div>
                <div><Kicker>IQ</Kicker><Mono>{s.efficiency !== null ? `${s.efficiency.toFixed(1)}%` : "—"}</Mono></div>
                <div><Kicker>Draft</Kicker><Mono>{s.draft_rank ? `#${s.draft_rank}` : "—"}</Mono></div>
              </div>
              <Body small>{`Carried by ${s.carried_by ?? "—"} · luck ${s.luck !== null ? signed(s.luck) : "—"}`}</Body>
            </div>
          ))}
        </Section>

        <Section title="Head to head" aside="all-time, playoffs too">
          <div className="flex gap-2">
            <Sub lit><Kicker lit>Owns</Kicker><Big size={24}>{m.owns?.name ?? "Nobody"}</Big><Mono>{m.owns ? record(m.owns) : "—"}</Mono></Sub>
            <Sub><Kicker>Owned by</Kicker><Big size={24}>{m.owned_by?.name ?? "Nobody"}</Big><Mono>{m.owned_by ? record(m.owned_by) : "—"}</Mono></Sub>
          </div>
          {m.head_to_head.map((h) => (
            <div key={h.owner_id} className="flex min-h-7 items-center gap-3">
              <span className="w-28 truncate text-[13px] font-semibold" style={{ color: ELITE.cream }}>{h.name ?? "—"}</span>
              <Diverging value={h.wins - h.losses} max={h2hMax} />
              <Mono className="w-12 text-right" lit={h.wins > h.losses}>{record(h)}</Mono>
            </div>
          ))}
        </Section>
      </div>
    </div>
  );
}
