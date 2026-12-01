"use client";

/* eslint-disable @next/next/no-img-element -- team logos come from anywhere (ESPN, Sleeper, uploads) */
import { useMemo, useState } from "react";
import { ANTON } from "@/components/elite/Elite";
import { ShareDialog } from "@/components/share/ShareButton";
import type { PlayoffWorld, WorldTeam } from "@/lib/bracketEngine";
import {
  boardSections,
  isLive,
  liveScore,
  oneSided,
  placementTitle,
  roadOf,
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
// user's pick from the "Playoff Bracket — SI style" canvas), alive since
// the same day ("Living Bracket" on the "Your Path + Living Bracket"
// canvas): live games show running scores and each side's chance to
// advance (backend playoff_live.py), the leader's line flows into the
// next box, the champion box glows, and tapping a team traces its road
// to the end, everyone else dimmed. Title odds sit under the title
// bracket. Boxes fill in only with real results (or What-If picks),
// lib/bracketBoard.ts.

const TITLE: Geometry = { cardW: 230, cardH: 84, slotW: 170, slotH: 64, endW: 180, endH: 172, gapIn: 24, gapOut: 40, connW: 22, stubW: 18, lineGap: 20 };
const SIDE: Geometry = { cardW: 200, cardH: 70, slotW: 120, slotH: 52, endW: 110, endH: 110, gapIn: 12, gapOut: 36, connW: 18, stubW: 12 };
const GREEN = "#39ff14";
const TONES: Record<Tone, { color: string; glow: string; line: string; border: string }> = {
  glory: { color: GREEN, glow: "rgba(57,255,20,0.4)", line: "rgba(245,244,236,0.38)", border: "rgba(57,255,20,0.25)" },
  plain: { color: "#f5f4ec", glow: "rgba(245,244,236,0.12)", line: "rgba(245,244,236,0.38)", border: "rgba(255,255,255,0.12)" },
  shame: { color: "#ff7a1a", glow: "rgba(255,122,26,0.35)", line: "rgba(255,122,26,0.55)", border: "rgba(255,122,26,0.35)" },
};
// A team without a logo gets its initials on one of these, by team id.
const TILE = ["#2f6bff", "#d63b35", "#7c4ddb", "#15803d", "#b45309", "#0369a1", "#be185d", "#475569", "#0f766e", "#854d0e", "#6d28d9", "#b91c1c"];
const MOTION = `
@media (prefers-reduced-motion: no-preference) {
  @keyframes wb-flow { from { background-position: 0 0 } to { background-position: 16px 0 } }
  @keyframes wb-glow { 0%, 100% { box-shadow: 0 0 18px var(--wb-glow) } 50% { box-shadow: 0 0 42px var(--wb-glow) } }
  @keyframes wb-dot { 0%, 100% { opacity: 1 } 50% { opacity: .3 } }
  .wb-flow { animation: wb-flow .6s linear infinite }
  .wb-glow { animation: wb-glow 2.6s ease-in-out infinite }
  .wb-dot { animation: wb-dot 1.4s ease-in-out infinite }
}`;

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

type Live = { chances: Record<string, number>; byCode: Map<string, BoardGame> };

/** A live game's leader and their chance to advance. */
function leader(g: BoardGame, chances: Record<string, number>): { team: number; chance: number | null } | null {
  if (!isLive(g) || g.a === null || g.b === null) return null;
  const aLeads = (g.score_a ?? 0) >= (g.score_b ?? 0);
  const ca = chances[g.code];
  return { team: aLeads ? g.a : g.b, chance: ca === undefined ? null : aLeads ? ca : 100 - ca };
}

function Board({
  layout,
  tree,
  teams,
  records,
  me,
  traced,
  road,
  live,
  titleOdds,
  onTrace,
  big,
}: {
  layout: Layout;
  tree: Tree;
  teams: Record<number, WorldTeam>;
  records: Record<number, string>;
  me: number | null;
  traced: number | null;
  road: Set<string>;
  live: Live;
  titleOdds: Record<number, number>;
  onTrace: (team: number) => void;
  big: boolean;
}) {
  const tone = TONES[tree.tone];
  const endTeam = layout.end.team !== null ? teams[layout.end.team] : null;
  const tracing = traced !== null;
  const lit = (code: string) => tracing && road.has(code);
  const rootLive = leader(tree.root, live.chances);
  return (
    <div className="relative mx-auto" style={{ width: layout.w, height: layout.h }}>
      {layout.conns.map((k, i) => {
        const on = lit(k.code);
        const color = on ? GREEN : tone.line;
        return (
          <div
            key={`k${i}`}
            className="absolute box-border transition-opacity"
            style={{
              left: k.x,
              top: k.y,
              width: k.w,
              height: k.h,
              border: `2px solid ${color}`,
              borderLeftWidth: k.open === "left" ? 0 : 2,
              borderRightWidth: k.open === "right" ? 0 : 2,
              borderRadius: k.open === "left" ? "0 10px 10px 0" : "10px 0 0 10px",
              filter: on ? "drop-shadow(0 0 4px rgba(57,255,20,0.7))" : undefined,
              opacity: tracing && !on ? 0.35 : 1,
            }}
          />
        );
      })}
      {layout.stubs.map((s, i) => {
        const g = live.byCode.get(s.code);
        const flowing = !tracing && g && isLive(g);
        const on = lit(s.code);
        return (
          <div
            key={`s${i}`}
            className={`absolute ${flowing ? "wb-flow" : ""}`}
            style={{
              left: s.x,
              top: s.y,
              width: s.w,
              height: flowing ? 3 : 2,
              background: flowing ? undefined : on ? GREEN : tone.line,
              backgroundImage: flowing ? `linear-gradient(90deg, ${GREEN} 50%, transparent 50%)` : undefined,
              backgroundSize: flowing ? "8px 3px" : undefined,
              opacity: tracing && !on ? 0.35 : 1,
            }}
          />
        );
      })}
      {layout.boxes.map((b) => {
        const team = b.team !== null ? teams[b.team] : null;
        const place = { left: b.x, top: b.y, width: b.w, height: b.h };
        if (!team) {
          const g = b.from ? live.byCode.get(b.from) : undefined;
          const lead = g ? leader(g, live.chances) : null;
          if (lead && !tracing) {
            return (
              <div key={b.key} className="absolute box-border flex flex-col items-center justify-center rounded-[10px] border-[1.5px] border-dashed border-[#39ff14]/60 bg-[#39ff14]/5" style={place}>
                <span className="text-[11px] font-extrabold tracking-wide text-[#f5f4ec]/65">LEADING{lead.chance !== null ? ` · ${Math.round(lead.chance)}%` : ""}</span>
                <span className={`${ANTON} text-lg text-[#9dff86] uppercase`}>{teams[lead.team]?.name}</span>
              </div>
            );
          }
          return (
            <div key={b.key} className="absolute box-border flex flex-col overflow-hidden rounded-[10px] border border-dashed border-[#f5f4ec]/30 bg-[#10151c]" style={{ ...place, opacity: tracing && !(b.from && road.has(b.from)) ? 0.4 : 1 }}>
              <div className="flex flex-1 items-center justify-center px-1 text-center text-xs font-bold text-[#f5f4ec]/65">{b.kind === "seed" ? `Seed ${b.seed ?? ""}` : b.label}</div>
              <div className="h-[18%] bg-[#f5f4ec]/12" />
            </div>
          );
        }
        const mine = b.team === me;
        const isTraced = b.team === traced;
        const wide = b.w >= 180;
        const score = liveScore(b, live.byCode);
        const g = b.plays ? live.byCode.get(b.plays) : undefined;
        const other = g && score !== null ? (b.side === 0 ? g.score_b : g.score_a) ?? 0 : null;
        const leading = score !== null && other !== null && score >= other;
        const ca = g ? live.chances[g.code] : undefined;
        const chance = score !== null && ca !== undefined ? (b.side === 0 ? ca : 100 - ca) : null;
        const border = isTraced ? `2px solid ${GREEN}` : leading ? "1.5px solid rgba(57,255,20,0.7)" : mine ? `2px solid ${GREEN}` : "1px solid rgba(255,255,255,0.16)";
        return (
          <button
            key={b.key}
            type="button"
            onClick={() => onTrace(team.team_id)}
            aria-pressed={isTraced}
            aria-label={`${b.seed ? `${b.seed} seed, ` : ""}${team.name}, ${team.team_name}${score !== null ? `, ${score.toFixed(1)} points` : ""}. Trace their road`}
            className={`absolute box-border flex flex-col overflow-hidden rounded-[10px] bg-[#18202b] text-left transition-[opacity,transform] hover:-translate-y-0.5 ${isTraced ? "wb-glow" : ""}`}
            style={{ ...place, border, opacity: tracing && !isTraced ? 0.42 : 1, ["--wb-glow" as string]: "rgba(57,255,20,0.6)" }}
          >
            <span className="flex min-h-0 flex-1 items-center gap-2.5 px-2.5">
              {b.seed !== null && (
                <span className={`${ANTON} leading-none text-[#f5f4ec]`} style={{ fontSize: big ? 34 : 24, minWidth: big ? 30 : 22 }}>
                  {b.seed}
                </span>
              )}
              <Logo team={team} size={big ? 40 : 30} />
              {wide && score === null && (
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[13px] font-bold text-[#f5f4ec]/85">{team.team_name}</span>
                  <span className={`${ANTON} text-[14px] text-[#f5f4ec]/70`}>{records[team.team_id]}</span>
                </span>
              )}
              {score !== null && (
                <span className={`${ANTON} ml-auto leading-none`} style={{ fontSize: big ? 28 : 20, color: leading ? GREEN : "rgba(245,244,236,0.55)" }}>
                  {score.toFixed(1)}
                </span>
              )}
            </span>
            <span className={`${ANTON} flex shrink-0 items-center justify-between gap-2 bg-[#f5f4ec] px-2.5 uppercase tracking-wide text-[#0b0f14]`} style={{ height: big ? 24 : 20, fontSize: big ? 15 : 13 }}>
              <span className="truncate">{team.name}</span>
              {chance !== null && <span style={{ fontSize: big ? 12 : 11, color: leading ? "#1f7a0a" : "#6b6f75" }}>{Math.round(chance)}%</span>}
            </span>
            {chance !== null && (
              <span className="flex h-1 shrink-0 bg-[#f5f4ec]/12">
                <span style={{ width: `${chance}%`, background: leading ? GREEN : "rgba(245,244,236,0.35)" }} />
              </span>
            )}
          </button>
        );
      })}
      <div
        className={`absolute box-border flex flex-col overflow-hidden rounded-[14px] bg-[#10151c] ${tree.tone === "glory" ? "wb-glow" : ""}`}
        style={{
          left: layout.end.x,
          top: layout.end.y,
          width: layout.end.w,
          height: layout.end.h,
          border: `2px solid ${tone.color}`,
          boxShadow: `0 0 26px ${tone.glow}`,
          ["--wb-glow" as string]: tone.glow,
          opacity: tracing && !road.has(tree.root.code) ? 0.4 : 1,
        }}
      >
        <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-2">
          {endTeam ? (
            <>
              <Logo team={endTeam} size={big ? 56 : 40} />
              <span className={`${ANTON} truncate text-center uppercase text-[#f5f4ec]`} style={{ fontSize: big ? 20 : 15, maxWidth: "100%" }}>
                {endTeam.name}
              </span>
            </>
          ) : tracing && road.has(tree.root.code) && tree.tone === "glory" && titleOdds[traced!] !== undefined ? (
            <>
              <span className={`${ANTON} leading-none text-[#39ff14]`} style={{ fontSize: big ? 40 : 26 }}>
                {Math.round(titleOdds[traced!])}%
              </span>
              <span className="text-center text-[11px] font-extrabold text-[#f5f4ec]/75 uppercase">{teams[traced!]?.name}&apos;s title odds</span>
            </>
          ) : (
            <>
              <Trophy size={big ? 60 : 40} color={tone.color} />
              {rootLive && <span className="text-[11px] font-extrabold text-[#f5f4ec]/75 uppercase">Leading: {teams[rootLive.team]?.name}</span>}
            </>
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
  chances,
  liveWeek,
  titleOdds,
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
  /** Live games' chance that team A advances (backend playoff_live.py). */
  chances: Record<string, number>;
  liveWeek: number | null;
  /** Simulated title odds, by team id. */
  titleOdds: Record<number, number>;
  /** Open a team's path (Your Path). */
  onTeam: (team: number) => void;
}) {
  const [sharing, setSharing] = useState(false);
  const [traced, setTraced] = useState<number | null>(null);
  const { trees, placements } = useMemo(() => boardSections(games), [games]);
  const byCode = useMemo(() => new Map(games.map((g) => [g.code, g])), [games]);
  const live: Live = { chances, byCode };
  const name = (t: number) => teams[t]?.name ?? "?";
  const [title, ...rest] = trees;
  const projected = world.status === "projected";
  const firstRound = title ? weeksShort(games.find((g) => g.round === 1)?.weeks ?? []) : "";
  const liveGames = games.filter(isLive);
  const titleTree = title ? new Set([...roadCodes(title, games)]) : new Set<string>();
  const alsoLive = liveGames.filter((g) => !titleTree.has(g.code));
  const roads = useMemo(() => new Map(trees.map((t) => [t.root.code, traced !== null ? roadOf(t, games, traced) : new Set<string>()])), [trees, games, traced]);
  const tracedRoad = traced !== null ? [...trees.flatMap((t) => [...(roads.get(t.root.code) ?? [])])].map((c) => byCode.get(c)!).filter(Boolean).sort((x, y) => x.round - y.round) : [];
  const trace = (t: number) => setTraced((cur) => (cur === t ? null : t));
  const oddsRows = Object.entries(titleOdds)
    .map(([t, p]) => ({ team: Number(t), pct: p }))
    .filter((r) => r.pct >= 0.5)
    .sort((x, y) => y.pct - x.pct)
    .slice(0, 4);

  return (
    <div className="flex flex-col gap-8">
      <style>{MOTION}</style>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          {liveGames.length > 0 && !whatIf && (
            <span className="flex items-center gap-2 self-start rounded-full border border-[#ff3b30]/50 bg-[#ff3b30]/15 px-3 py-1">
              <span className="wb-dot size-2 rounded-full bg-[#ff3b30]" />
              <span className={`${ANTON} text-sm tracking-wider text-[#ff8a80]`}>LIVE{liveWeek ? ` · WEEK ${liveWeek}` : ""}</span>
            </span>
          )}
          <h2 className={`${ANTON} m-0 text-4xl uppercase leading-none tracking-wide sm:text-5xl`}>
            <span className="text-[#39ff14]">{projected ? "Bracket projection" : "The bracket"}</span>
            {projected && week ? ` after Week ${week}` : ""}
          </h2>
          <div className="flex flex-wrap items-center gap-2.5 text-sm text-[#f5f4ec]/78">
            <span className={`${ANTON} rounded px-2 py-0.5 tracking-wider text-[#0b0f14]`} style={{ background: whatIf ? GREEN : projected ? "#ffb000" : "#f5f4ec" }}>
              {whatIf ? "WHAT-IF" : projected ? "PROJECTED" : "LIVE BRACKET"}
            </span>
            {whatIf
              ? "Your what-if world. Picked games fill in."
              : projected
                ? `If the season ended today.${world.regular_season_last_week ? ` Seeds lock after Week ${world.regular_season_last_week}.` : ""} Tap a team to trace their road.`
                : "Real seeds, real results. Tap a team to trace their road."}
          </div>
        </div>
        {!whatIf && (
          <button type="button" onClick={() => setSharing(true)} className="min-h-11 rounded-full border border-[#39ff14]/55 px-4 text-sm font-extrabold text-[#39ff14] hover:bg-[#39ff14]/10">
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
          <div className="overflow-x-auto rounded-[18px] border px-5 py-7" style={{ borderColor: TONES.glory.border, background: "radial-gradient(ellipse at 50% 40%, rgba(57,255,20,0.10), rgba(57,255,20,0) 55%), #0f141b" }}>
            <Board layout={twoSided(title, games, TITLE)} tree={title} teams={teams} records={records} me={me} traced={traced} road={roads.get(title.root.code) ?? new Set()} live={live} titleOdds={titleOdds} onTrace={trace} big />
          </div>
        </section>
      )}

      {traced !== null && (
        <section className="flex flex-wrap items-start gap-4 rounded-2xl border border-[#39ff14]/35 bg-[#121821] p-4">
          <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className={`${ANTON} m-0 text-xl tracking-wide uppercase`}>{name(traced)}&apos;s road</h3>
              <button type="button" onClick={() => setTraced(null)} aria-label="Stop tracing" className="flex size-11 items-center justify-center rounded-full border border-white/15 text-lg">
                ×
              </button>
            </div>
            {tracedRoad.map((g) => {
              const opp = g.a === traced ? g.b : g.b === traced ? g.a : null;
              const score = isLive(g) ? `${(g.a === traced ? g.score_a : g.score_b)?.toFixed(1)} – ${(g.a === traced ? g.score_b : g.score_a)?.toFixed(1)}` : null;
              return (
                <div key={g.code} className="flex gap-3">
                  <span className="mt-1 size-3 shrink-0 rounded-full" style={{ background: g.settled ? (g.winner === traced ? GREEN : "#ff7a1a") : isLive(g) ? "#ff3b30" : "#ffb000" }} />
                  <div>
                    <div className={`${ANTON} text-xs tracking-wider text-[#9dff86]`}>
                      {g.label.toUpperCase()} · {weeksShort(g.weeks).toUpperCase()}
                    </div>
                    <div className="text-sm font-extrabold">
                      {opp !== null ? `vs ${name(opp)}` : "Opponent to be decided"}
                      {score ? ` · ${score}` : g.settled ? (g.winner === traced ? " · Won" : " · Lost") : ""}
                    </div>
                  </div>
                </div>
              );
            })}
            {titleOdds[traced] !== undefined && <p className="m-0 text-sm text-[#f5f4ec]/75">{Math.round(titleOdds[traced])}% to win it all.</p>}
          </div>
          <button type="button" onClick={() => onTeam(traced)} className="min-h-11 self-end rounded-full bg-[#39ff14] px-4 text-sm font-extrabold text-[#0b0f14]">
            See {name(traced)}&apos;s path →
          </button>
        </section>
      )}

      {oddsRows.length > 0 && !whatIf && (
        <section className="flex flex-col gap-2.5 rounded-2xl border border-white/10 bg-[#121821] p-4">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className={`${ANTON} m-0 text-lg tracking-wide`}>TITLE ODDS</h3>
            <span className="text-xs text-[#f5f4ec]/65">Simulated playoffs</span>
          </div>
          {oddsRows.map((r) => (
            <div key={r.team} className="flex items-center gap-3">
              <span className="w-24 truncate text-sm font-extrabold">{name(r.team)}</span>
              <div className="flex h-2.5 flex-1 overflow-hidden rounded bg-[#f5f4ec]/10">
                <div style={{ width: `${(100 * r.pct) / oddsRows[0].pct}%`, background: "linear-gradient(90deg, #1f9e0a, #39ff14)" }} />
              </div>
              <span className={`${ANTON} w-12 text-right`}>{Math.round(r.pct)}%</span>
            </div>
          ))}
        </section>
      )}

      {alsoLive.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <h3 className={`${ANTON} m-0 text-xl uppercase tracking-wide`}>Also live</h3>
          <div className="grid gap-2.5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
            {alsoLive.map((g) => {
              const aLeads = (g.score_a ?? 0) >= (g.score_b ?? 0);
              return (
                <div key={g.code} className="flex flex-col gap-1 rounded-xl border bg-[#141a22] p-3" style={{ borderColor: g.toilet_bowl ? "rgba(255,122,26,0.35)" : "rgba(255,255,255,0.1)" }}>
                  <span className={`${ANTON} text-xs tracking-wider`} style={{ color: g.toilet_bowl ? "#ff7a1a" : "#f5f4ec" }}>
                    {g.label.toUpperCase()}
                  </span>
                  {([["a", g.a, g.score_a, aLeads], ["b", g.b, g.score_b, !aLeads]] as const).map(([k, t, s, lead]) => (
                    <div key={k} className="flex justify-between text-sm">
                      <b>{t !== null ? name(t) : "?"}</b>
                      <span className={ANTON} style={{ color: lead ? GREEN : "rgba(245,244,236,0.55)" }}>
                        {(s ?? 0).toFixed(1)}
                      </span>
                    </div>
                  ))}
                </div>
              );
            })}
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
                  <Board layout={oneSided(tree, games, SIDE)} tree={tree} teams={teams} records={records} me={me} traced={traced} road={roads.get(tree.root.code) ?? new Set()} live={live} titleOdds={titleOdds} onTrace={trace} big={false} />
                </div>
                {tree.take === "loser" && <p className="m-0 text-sm text-[#f5f4ec]/78">Lose to move on. The Toilet Bowl&apos;s loser finishes last.</p>}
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
                  {isLive(g) && (
                    <div className={`${ANTON} text-sm`}>
                      {(g.score_a ?? 0).toFixed(1)} – {(g.score_b ?? 0).toFixed(1)} <span className="text-[#ff8a80]">LIVE</span>
                    </div>
                  )}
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

/** Every game in a bracket tree. */
function roadCodes(tree: Tree, games: BoardGame[]): string[] {
  const byCode = new Map(games.map((g) => [g.code, g]));
  const out: string[] = [];
  const walk = (g: BoardGame) => {
    out.push(g.code);
    for (const s of g.sources) if (s.kind !== "seed") walk(byCode.get(s.code)!);
  };
  walk(tree.root);
  return out;
}
