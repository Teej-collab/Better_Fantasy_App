"use client";

/* eslint-disable @next/next/no-img-element -- team logos come from anywhere (ESPN, Sleeper, uploads) */
import { useMemo, useState } from "react";
import { ANTON } from "@/components/elite/Elite";
import { ShareDialog } from "@/components/share/ShareButton";
import type { PlayoffWorld, WorldTeam } from "@/lib/bracketEngine";
import {
  boardSections,
  oneSided,
  placementTitle,
  sideText,
  twoSided,
  weeksShort,
  type BoardGame,
  type Geometry,
  type Layout,
  type Tone,
  type Tree,
} from "@/lib/bracketBoard";

// The Bracket tab drawn like a CFP projection graphic (2026-12-01, the
// user's pick from the "Playoff Bracket — SI style" canvas): the title
// bracket two-sided with the champion in the middle, every other bracket
// read left to right under it, then the placement games in words. Boxes
// fill in only with real results (or What-If picks), lib/bracketBoard.ts.

const TITLE: Geometry = { cardW: 230, cardH: 84, slotW: 170, slotH: 64, endW: 180, endH: 172, gapIn: 24, gapOut: 40, connW: 22, stubW: 18, lineGap: 20 };
const SIDE: Geometry = { cardW: 200, cardH: 70, slotW: 120, slotH: 52, endW: 110, endH: 110, gapIn: 12, gapOut: 36, connW: 18, stubW: 12 };
const TONES: Record<Tone, { color: string; glow: string; line: string; border: string }> = {
  glory: { color: "#39ff14", glow: "rgba(57,255,20,0.4)", line: "rgba(245,244,236,0.38)", border: "rgba(57,255,20,0.25)" },
  plain: { color: "#f5f4ec", glow: "rgba(245,244,236,0.12)", line: "rgba(245,244,236,0.38)", border: "rgba(255,255,255,0.12)" },
  shame: { color: "#ff7a1a", glow: "rgba(255,122,26,0.35)", line: "rgba(255,122,26,0.55)", border: "rgba(255,122,26,0.35)" },
};
// A team without a logo gets its initials on one of these, by team id.
const TILE = ["#2f6bff", "#d63b35", "#7c4ddb", "#15803d", "#b45309", "#0369a1", "#be185d", "#475569", "#0f766e", "#854d0e", "#6d28d9", "#b91c1c"];

function initials(name: string): string {
  return name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
}

function Logo({ team, size }: { team: WorldTeam; size: number }) {
  const [broken, setBroken] = useState(false);
  if (team.logo_url && !broken) {
    return <img src={team.logo_url} alt="" width={size} height={size} onError={() => setBroken(true)} className="shrink-0 rounded-lg object-cover" style={{ width: size, height: size }} />;
  }
  return (
    <div className={`${ANTON} flex shrink-0 items-center justify-center rounded-lg text-white`} style={{ width: size, height: size, background: TILE[team.team_id % TILE.length], fontSize: size * 0.42 }}>
      {initials(team.team_name)}
    </div>
  );
}

const Trophy = ({ size, color }: { size: number; color: string }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
    <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
    <path d="M4 22h16" />
    <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
    <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
    <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
  </svg>
);

function Board({
  layout,
  tree,
  teams,
  records,
  me,
  onTeam,
  big,
}: {
  layout: Layout;
  tree: Tree;
  teams: Record<number, WorldTeam>;
  records: Record<number, string>;
  me: number | null;
  onTeam: (team: number) => void;
  big: boolean;
}) {
  const tone = TONES[tree.tone];
  const endTeam = layout.end.team !== null ? teams[layout.end.team] : null;
  return (
    <div className="relative mx-auto" style={{ width: layout.w, height: layout.h }}>
      {layout.conns.map((k, i) => (
        <div
          key={`k${i}`}
          className="absolute box-border"
          style={{
            left: k.x,
            top: k.y,
            width: k.w,
            height: k.h,
            border: `2px solid ${tone.line}`,
            borderLeftWidth: k.open === "left" ? 0 : 2,
            borderRightWidth: k.open === "right" ? 0 : 2,
            borderRadius: k.open === "left" ? "0 10px 10px 0" : "10px 0 0 10px",
          }}
        />
      ))}
      {layout.stubs.map((s, i) => (
        <div key={`s${i}`} className="absolute" style={{ left: s.x, top: s.y, width: s.w, height: 2, background: tone.line }} />
      ))}
      {layout.boxes.map((b) => {
        const team = b.team !== null ? teams[b.team] : null;
        const place = { left: b.x, top: b.y, width: b.w, height: b.h };
        if (!team) {
          return (
            <div key={b.key} className="absolute box-border flex flex-col overflow-hidden rounded-[10px] border border-dashed border-[#f5f4ec]/30 bg-[#10151c]" style={place}>
              <div className="flex flex-1 items-center justify-center px-1 text-center text-xs font-bold text-[#f5f4ec]/65">{b.kind === "seed" ? `Seed ${b.seed ?? ""}` : b.label}</div>
              <div className="h-[18%] bg-[#f5f4ec]/12" />
            </div>
          );
        }
        const mine = b.team === me;
        const wide = b.w >= 180;
        return (
          <button
            key={b.key}
            type="button"
            onClick={() => onTeam(team.team_id)}
            aria-label={`${b.seed ? `${b.seed} seed, ` : ""}${team.name}, ${team.team_name}. See their path`}
            className="absolute box-border flex flex-col overflow-hidden rounded-[10px] bg-[#18202b] text-left transition-transform hover:-translate-y-0.5"
            style={{ ...place, border: mine ? "2px solid #39ff14" : "1px solid rgba(255,255,255,0.16)", boxShadow: mine ? "0 0 14px rgba(57,255,20,0.35)" : undefined }}
          >
            <span className="flex min-h-0 flex-1 items-center gap-2.5 px-2.5">
              {b.seed !== null && (
                <span className={`${ANTON} leading-none text-[#f5f4ec]`} style={{ fontSize: big ? 34 : 24, minWidth: big ? 30 : 22 }}>
                  {b.seed}
                </span>
              )}
              <Logo team={team} size={big ? 40 : 30} />
              {wide && (
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[13px] font-bold text-[#f5f4ec]/85">{team.team_name}</span>
                  <span className={`${ANTON} text-[14px] text-[#f5f4ec]/70`}>{records[team.team_id]}</span>
                </span>
              )}
            </span>
            <span className={`${ANTON} flex shrink-0 items-center truncate bg-[#f5f4ec] px-2.5 uppercase tracking-wide text-[#0b0f14]`} style={{ height: big ? 24 : 20, fontSize: big ? 15 : 13 }}>
              {team.name}
            </span>
          </button>
        );
      })}
      <div
        className="absolute box-border flex flex-col overflow-hidden rounded-[14px] bg-[#10151c]"
        style={{ left: layout.end.x, top: layout.end.y, width: layout.end.w, height: layout.end.h, border: `2px solid ${tone.color}`, boxShadow: `0 0 26px ${tone.glow}` }}
      >
        <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-2">
          {endTeam ? (
            <>
              <Logo team={endTeam} size={big ? 56 : 40} />
              <span className={`${ANTON} truncate text-center uppercase text-[#f5f4ec]`} style={{ fontSize: big ? 20 : 15, maxWidth: "100%" }}>
                {endTeam.name}
              </span>
            </>
          ) : (
            <Trophy size={big ? 64 : 40} color={tone.color} />
          )}
        </div>
        <div className={`${ANTON} py-1.5 text-center uppercase tracking-wide text-[#0b0f14]`} style={{ background: tone.color, fontSize: big ? 22 : 15 }}>
          {tree.endLabel}
        </div>
      </div>
    </div>
  );
}

export function ProjectionBoard({
  world,
  games,
  teams,
  records,
  me,
  season,
  week,
  whatIf,
  onTeam,
}: {
  world: PlayoffWorld;
  games: BoardGame[];
  teams: Record<number, WorldTeam>;
  records: Record<number, string>;
  me: number | null;
  season: number;
  /** The last week played: "Projected after Week N". */
  week: number | null;
  /** Showing a What-If world rather than reality. */
  whatIf: boolean;
  onTeam: (team: number) => void;
}) {
  const [sharing, setSharing] = useState(false);
  const { trees, placements } = useMemo(() => boardSections(games), [games]);
  const byCode = useMemo(() => new Map(games.map((g) => [g.code, g])), [games]);
  const name = (t: number) => teams[t]?.name ?? "?";
  const [title, ...rest] = trees;
  const projected = world.status === "projected";
  const firstRound = title ? weeksShort(games.find((g) => g.round === 1)?.weeks ?? []) : "";

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <h2 className={`${ANTON} m-0 text-4xl uppercase leading-none tracking-wide sm:text-5xl`}>
            <span className="text-[#39ff14]">{projected ? "Bracket projection" : "The bracket"}</span>
            {projected && week ? ` after Week ${week}` : ""}
          </h2>
          <div className="flex flex-wrap items-center gap-2.5 text-sm text-[#f5f4ec]/78">
            <span className={`${ANTON} rounded px-2 py-0.5 tracking-wider text-[#0b0f14]`} style={{ background: whatIf ? "#39ff14" : projected ? "#ffb000" : "#f5f4ec" }}>
              {whatIf ? "WHAT-IF" : projected ? "PROJECTED" : "LIVE"}
            </span>
            {whatIf
              ? "Your what-if world. Picked games fill in."
              : projected
                ? `If the season ended today.${world.regular_season_last_week ? ` Seeds lock after Week ${world.regular_season_last_week}.` : ""} Boxes fill in as games go final.`
                : "Real seeds, real results. Boxes fill in as games go final."}
          </div>
        </div>
        {!whatIf && (
          <button
            type="button"
            onClick={() => setSharing(true)}
            className="min-h-11 rounded-full border border-[#39ff14]/55 px-4 text-sm font-extrabold text-[#39ff14] hover:bg-[#39ff14]/10"
          >
            Share the bracket ↗
          </button>
        )}
      </header>

      {title && (
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h3 className={`${ANTON} m-0 text-2xl uppercase tracking-wide text-[#39ff14]`}>{title.title}</h3>
            <span className="text-sm text-[#f5f4ec]/70">
              {firstRound} → {weeksShort(title.root.weeks)}
            </span>
          </div>
          <div
            className="overflow-x-auto rounded-[18px] border px-5 py-7"
            style={{ borderColor: TONES.glory.border, background: "radial-gradient(ellipse at 50% 40%, rgba(57,255,20,0.10), rgba(57,255,20,0) 55%), #0f141b" }}
          >
            <Board layout={twoSided(title, games, TITLE)} tree={title} teams={teams} records={records} me={me} onTeam={onTeam} big />
          </div>
        </section>
      )}

      {rest.length > 0 && (
        <div className="flex flex-wrap gap-6">
          {rest.map((tree) => {
            const tone = TONES[tree.tone];
            return (
              <section key={tree.root.code} className="flex min-w-0 flex-[1_1_520px] flex-col gap-3">
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <h3 className={`${ANTON} m-0 text-xl uppercase tracking-wide`} style={{ color: tone.color }}>
                    {tree.title}
                  </h3>
                  <span className="text-sm text-[#f5f4ec]/70">{tree.take === "loser" ? "Losers advance" : weeksShort(tree.root.weeks)}</span>
                </div>
                <div className="overflow-x-auto rounded-2xl border bg-[#0f141b] px-4 py-5" style={{ borderColor: tone.border }}>
                  <Board layout={oneSided(tree, games, SIDE)} tree={tree} teams={teams} records={records} me={me} onTeam={onTeam} big={false} />
                </div>
                {tree.take === "loser" && (
                  <p className="m-0 text-sm text-[#f5f4ec]/78">Lose to move on. The Toilet Bowl&apos;s loser finishes last.</p>
                )}
              </section>
            );
          })}
        </div>
      )}

      {placements.length > 0 && (
        <section className="flex flex-col gap-3">
          <h3 className={`${ANTON} m-0 text-xl uppercase tracking-wide`}>Placement games</h3>
          <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
            {placements.map((g) => {
              const done = g.settled && g.winner !== null;
              return (
                <div key={g.code} className="flex flex-col gap-1.5 rounded-xl border border-white/10 bg-[#141a22] px-4 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className={`${ANTON} text-lg uppercase tracking-wide text-[#39ff14]`}>{placementTitle(g)}</span>
                    <span className="text-xs text-[#f5f4ec]/65">{weeksShort(g.weeks)}</span>
                  </div>
                  <div className="text-sm leading-snug text-[#f5f4ec]/90">
                    {sideText(g, 0, byCode, name)} <span className={`${ANTON} text-[#f5f4ec]/60`}>VS</span> {sideText(g, 1, byCode, name)}
                  </div>
                  {done && <div className="text-xs font-bold text-[#39ff14]">{name(g.winner!)} won</div>}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {sharing && <ShareDialog shareRef={{ kind: "bracket", season }} title={`${season} bracket`} onClose={() => setSharing(false)} />}
    </div>
  );
}
