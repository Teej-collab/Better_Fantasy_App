"use client";

import { useEffect, useMemo, useState } from "react";
import { ANTON, SATISFY } from "@/components/elite/Elite";
import { ShareDialog } from "@/components/share/ShareButton";
import type { PlayoffOdds } from "@/lib/api";
import { ordinal, type PlayoffWorld, type World, type WorldTeam } from "@/lib/bracketEngine";
import {
  firstOpponent,
  GOAL_CHIP,
  goalClinch,
  goalsOf,
  goalVerdict,
  goalWord,
  pathKind,
  pathRows,
  resultState,
  rootWhy,
  seedText,
  weekPoints,
  weeksText,
  type Goal,
  type PathSide,
  type PathsResponse,
  type RaceRow,
  type TeamPath,
} from "@/lib/pathGuide";

// Your Path (2026-12-01, the user's combined pick from the "Your Path +
// Living Bracket" canvas): the chance to get in, the fork at this week's
// game, every way in as scenario cards (lib/pathGuide.ts, backend
// playoff_paths.py), the points race that decides the points paths, what
// to root for (only what the paths need), and the road if they get in.
// Replaces the Tower (the old PathView). Game day ticks each result live.

const GREEN = "#39ff14";
const ORANGE = "#ff7a1a";

function pct(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (n >= 99.95) return "IN";
  if (n > 0 && n < 1) return "<1%";
  return `${Math.round(n)}%`;
}

function Ring({ value }: { value: number }) {
  const p = Math.max(0, Math.min(100, value));
  return (
    <div className="relative size-[120px] shrink-0">
      <div className="absolute inset-0 rounded-full" style={{ background: `conic-gradient(${GREEN} 0 ${p}%, rgba(245,244,236,0.1) ${p}% 100%)` }} />
      <div className="absolute inset-[10px] flex flex-col items-center justify-center rounded-full bg-[#121821]">
        <span className={`${ANTON} text-[36px] leading-none text-[#39ff14]`}>{pct(value)}</span>
        <span className="text-[11px] font-bold tracking-wide text-[#f5f4ec]/70">TO GET IN</span>
      </div>
    </div>
  );
}

function PathCard({
  path,
  n,
  name,
  teamName,
  goal,
  world,
  week,
  onShare,
}: {
  path: TeamPath;
  n: number;
  name: (t: number) => string;
  teamName: string;
  goal: Goal | undefined;
  world: PlayoffWorld;
  week: number;
  onShare?: () => void;
}) {
  const rows = pathRows(path, name);
  const states = rows.map((r) => (r.result ? resultState(r.result, world, week) : null));
  const missed = states.some((s) => s?.state === "miss");
  const done = states.filter((s) => s?.state === "hit").length;
  const needed = rows.filter((r) => r.result).length;
  return (
    <article
      className="flex min-w-0 flex-col gap-2.5 rounded-2xl p-3.5"
      style={{
        background: "radial-gradient(ellipse at 50% 0%, rgba(57,255,20,0.16), rgba(57,255,20,0) 50%), #121821",
        border: `1.5px solid ${missed ? "rgba(245,244,236,0.15)" : "rgba(57,255,20,0.5)"}`,
        opacity: missed ? 0.55 : 1,
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className={`${ANTON} rounded-lg border-2 border-[#39ff14] px-3 text-[24px] leading-tight text-[#39ff14]`}>PATH {n}</span>
        <div className="flex items-center gap-2">
          {needed > 0 && (
            <span className={`${ANTON} rounded px-2 py-0.5 text-xs tracking-wide`} style={{ background: missed ? "rgba(255,122,26,0.16)" : "rgba(57,255,20,0.14)", color: missed ? "#ff9a4a" : "#9dff86" }}>
              {missed ? "OFF THE TABLE" : `${done} OF ${needed} DONE`}
            </span>
          )}
          {onShare && (
            <button type="button" onClick={onShare} aria-label={`Share path ${n}`} className="flex size-11 items-center justify-center rounded-full border border-white/20 text-[#f5f4ec] hover:border-[#39ff14]">
              ↗
            </button>
          )}
        </div>
      </div>
      <p className="m-0 text-[13px] text-[#f5f4ec]/75">{pathKind(path)}</p>
      {rows.map((r, i) => {
        const s = states[i];
        const tab = s?.state === "hit" ? GREEN : s?.state === "miss" ? ORANGE : r.result ? "rgba(11,15,20,0.22)" : GREEN;
        const tag = !s ? "" : s.state === "hit" ? "✓ FINAL" : s.state === "miss" ? "✗ FINAL" : s.state === "live" ? (s.lead ? "LIVE · LEADS" : "LIVE · TRAILS") : "";
        return (
          <div key={i} className="flex min-h-11 items-stretch overflow-hidden rounded-md" style={{ background: s?.state === "miss" ? "rgba(245,244,236,0.3)" : "#f5f4ec" }}>
            <span className={`${ANTON} flex w-9 shrink-0 items-center justify-center text-xl text-[#0b0f14]`} style={{ background: tab }}>
              {i + 1}
            </span>
            <span className={`${ANTON} flex flex-1 items-center px-2.5 py-1.5 text-[17px] leading-tight text-[#0b0f14]`}>{r.text}</span>
            {tag && <span className={`${ANTON} flex items-center pr-2.5 text-[11px] tracking-wide`} style={{ color: s?.state === "hit" ? "#1f7a0a" : "#b4530b" }}>{tag}</span>}
          </div>
        );
      })}
      <div className="flex-1" />
      <div className="rounded-xl p-2.5 text-center text-[#0b0f14]" style={{ background: GREEN }}>
        <div className={`${ANTON} text-[26px] leading-none uppercase`}>{goalVerdict(goal, teamName)}</div>
        <div className={`${ANTON} text-[13px] tracking-wide`}>{seedText(path.seed, world.games)}</div>
      </div>
    </article>
  );
}

function Race({ race, name, world, week, me }: { race: RaceRow[]; name: (t: number) => string; world: PlayoffWorld; week: number; me: number }) {
  const rows = race.map((r) => ({ ...r, live: r.points_for + weekPoints(world, week, r.team_id) }));
  const top = Math.max(...rows.map((r) => r.live));
  const low = Math.min(...rows.map((r) => r.live));
  const mine = rows.find((r) => r.team_id === me)?.live ?? 0;
  const live = rows.some((r) => weekPoints(world, week, r.team_id) > 0);
  return (
    <section className="flex flex-col gap-2 rounded-2xl border border-white/10 bg-[#0f141b] p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className={`${ANTON} m-0 text-lg tracking-wide`}>THE POINTS RACE</h3>
        <span className="text-xs text-[#f5f4ec]/65">{live ? "Live, with this week's points" : "Decides the points paths"}</span>
      </div>
      {rows.map((r) => {
        const gap = mine - r.live;
        return (
          <div key={r.team_id} className="flex items-center gap-2">
            <span className="w-24 truncate text-sm font-extrabold" style={{ color: r.team_id === me ? GREEN : "#f5f4ec" }}>
              {name(r.team_id)}
            </span>
            <div className="flex h-2 flex-1 overflow-hidden rounded bg-[#f5f4ec]/10">
              <div style={{ width: `${top === low ? 100 : 12 + (88 * (r.live - low)) / (top - low)}%`, background: r.team_id === me ? GREEN : "rgba(245,244,236,0.4)" }} />
            </div>
            <span className={`${ANTON} w-16 text-right text-sm`}>{r.live.toFixed(1)}</span>
            <span className={`${ANTON} w-14 text-right text-sm`} style={{ color: gap >= 0 ? "#9dff86" : "#ff9a4a" }}>
              {r.team_id === me ? "" : `${gap >= 0 ? "+" : "−"}${Math.abs(gap).toFixed(1)}`}
            </span>
          </div>
        );
      })}
      <p className="m-0 text-xs leading-snug text-[#f5f4ec]/65">
        Season points for.{" "}
        {rows
          .filter((r) => r.joins !== "either" && r.team_id !== me)
          .map((r) => `${name(r.team_id)} joins only with a ${r.joins}`)
          .join(" · ")}
      </p>
    </section>
  );
}

export function YourPath({
  season,
  world,
  today,
  teams,
  team,
  onTeam,
}: {
  season: number;
  world: PlayoffWorld;
  /** The standings as they are today (seeds for the road ahead). */
  today: World;
  teams: Record<number, WorldTeam>;
  team: number;
  onTeam: (team: number) => void;
}) {
  const [data, setData] = useState<{ team: number; body: PathsResponse | null } | null>(null);
  const [odds, setOdds] = useState<{ team: number; odds: PlayoffOdds | null } | null>(null);
  const [share, setShare] = useState<number | "all" | null>(null);
  // Which race the cards show (2026-12-07): a playoff spot, the bye, the
  // 1 seed. Per team; a team already in starts on the next race.
  const [picked, setPicked] = useState<{ team: number; goal: Goal } | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/backend/seasons/${season}/playoffs/paths?team=${team}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: PathsResponse | null) => live && setData({ team, body }))
      .catch(() => live && setData({ team, body: null }));
    fetch(`/api/backend/seasons/${season}/playoffs/odds?team=${team}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { odds: null }))
      .then((b: { odds: PlayoffOdds | null }) => live && setOdds({ team, odds: b.odds }))
      .catch(() => live && setOdds({ team, odds: null }));
    return () => {
      live = false;
    };
  }, [season, team]);

  const name = (t: number) => teams[t]?.name ?? "?";
  const me = teams[team];
  const body = data?.team === team ? data.body : undefined;
  const o = odds?.team === team ? odds.odds : undefined;
  const mine = o?.teams.find((t) => t.team_id === team);
  const seedToday = today.standings.find((r) => r.team_id === team)?.seed ?? null;
  const goals = goalsOf(body?.paths ?? null);
  const goal: Goal = (picked?.team === team && goals.some((g) => g.goal === picked.goal) ? picked.goal : goals[0]?.goal) ?? "playoffs";
  const p = goals.find((g) => g.goal === goal) ?? body?.paths ?? null;
  const oddsOk = goal === "playoffs";
  const status = body?.lines?.status ?? null;
  const win: PathSide | undefined = p?.win ?? p?.any;
  const loss: PathSide | undefined = p?.loss;
  const lockCount = win?.paths.length ?? 0;
  const chips = useMemo(() => [...world.teams].sort((a, b) => (today.standings.find((r) => r.team_id === a.team_id)?.seed ?? 99) - (today.standings.find((r) => r.team_id === b.team_id)?.seed ?? 99)), [world.teams, today]);
  const seedName = (s: number) => {
    const t = today.standings.find((r) => r.seed === s)?.team_id;
    return t ? name(t) : `the ${s} seed`;
  };
  const firstSeed = win?.paths.find((x) => x.seed)?.seed ?? win?.seed ?? null;
  // The road if they get in: their first game (from the likeliest seed),
  // the final, and the title odds.
  const road = (() => {
    if (!firstSeed) return [];
    const opp = firstSeed[0] === firstSeed[1] ? firstOpponent(firstSeed[0], world.games) : null;
    const opener = world.games.find((g) => g.bracket === "winners" && g.round === (opp === "bye" ? 2 : 1));
    const final = world.games.find((g) => g.bracket === "winners" && g.places?.[0] === 1);
    return [
      {
        when: weeksText(opener?.weeks ?? []),
        what: opp === "bye" ? "A bye, then the semis" : opp ? `At the ${opp.seed} seed` : `As the ${firstSeed[0]} or ${firstSeed[1]} seed`,
        note: opp && opp !== "bye" ? `${seedName(opp.seed)} today` : "",
        color: "#f5f4ec",
      },
      { when: weeksText(final?.weeks ?? []), what: "The final", note: "For the title", color: "#f5f4ec" },
      { when: "TITLE", what: pct(mine?.title_pct), note: "Champion odds", color: GREEN },
    ];
  })();

  return (
    <div className="flex flex-col gap-6 text-[#f5f4ec]">
      <div className="flex gap-2 overflow-x-auto pb-1">
        {chips.map((t) => {
          const on = t.team_id === team;
          return (
            <button
              key={t.team_id}
              type="button"
              onClick={() => onTeam(t.team_id)}
              className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-extrabold"
              style={{ background: on ? "#f5f4ec" : "transparent", color: on ? "#0b0f14" : "#f5f4ec", border: on ? "1px solid #f5f4ec" : "1px solid rgba(255,255,255,0.18)" }}
            >
              {t.name}
            </button>
          );
        })}
      </div>

      {body === undefined ? (
        <div className="h-96 animate-pulse rounded-3xl bg-[#12161c]" aria-label="Loading the path" />
      ) : (
        <div className="flex flex-wrap items-start gap-6">
          <div className="flex min-w-0 flex-[1_1_360px] flex-col">
            <section className="flex items-center gap-4 rounded-[18px] border border-[#39ff14]/30 p-4" style={{ background: "radial-gradient(circle at 15% 30%, rgba(57,255,20,0.16), rgba(57,255,20,0) 60%), #121821" }}>
              <Ring value={mine?.playoff_pct ?? (status === "clinched" ? 100 : 0)} />
              <div className="flex min-w-0 flex-col gap-1">
                <span className={`${ANTON} text-3xl leading-none uppercase`}>{me?.name}</span>
                <span className="text-sm text-[#f5f4ec]/75">
                  {me?.team_name} · {p?.record ?? ""}
                </span>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {seedToday && <span className={`${ANTON} rounded bg-[#f5f4ec]/10 px-2 py-0.5 text-xs tracking-wide`}>{ordinal(seedToday).toUpperCase()} TODAY</span>}
                  {lockCount > 0 && <span className={`${ANTON} rounded bg-[#39ff14]/15 px-2 py-0.5 text-xs tracking-wide text-[#9dff86]`}>{lockCount} {lockCount === 1 ? "WAY" : "WAYS"} TO LOCK IT</span>}
                  {mine && mine.title_pct > 0 && <span className={`${ANTON} rounded bg-[#f5f4ec]/10 px-2 py-0.5 text-xs tracking-wide`}>{pct(mine.title_pct)} TITLE</span>}
                </div>
              </div>
            </section>

            {body?.lines && (status !== "alive" || !p) && (
              <section className="mt-4 flex flex-col gap-1.5 rounded-2xl border border-white/10 bg-[#141a22] p-4">
                {body.lines.lines.map((l) => (
                  <div key={l} className="flex items-start gap-2 text-sm">
                    <span className="mt-1.5 size-2 shrink-0 rounded-full" style={{ background: l.startsWith("Eliminated") ? ORANGE : GREEN }} />
                    {l}
                  </div>
                ))}
              </section>
            )}

            {p && p.opponent_id !== null && win && loss && (
              <>
                <div className="mx-auto h-6 w-[3px] bg-[#f5f4ec]/50" />
                <div className="mx-auto flex flex-col items-center rounded-2xl border-2 border-[#f5f4ec] bg-[#121821] px-6 py-3">
                  <span className={`${ANTON} text-[13px] tracking-widest text-[#f5f4ec]/70`}>WEEK {p.week} · THE FORK</span>
                  <span className={`${ANTON} text-2xl uppercase`}>vs {name(p.opponent_id)}</span>
                </div>
                <div className="relative h-10" aria-hidden>
                  <div className="absolute top-0 left-1/2 h-4 w-[3px] -translate-x-1/2 bg-[#f5f4ec]/50" />
                  <div className="absolute top-4 right-1/4 left-1/4 h-[3px]" style={{ background: `linear-gradient(90deg, ${GREEN}, ${ORANGE})` }} />
                  <div className="absolute top-4 left-1/4 h-6 w-[3px] -translate-x-1/2" style={{ background: GREEN }} />
                  <div className="absolute top-4 right-1/4 h-6 w-[3px] translate-x-1/2" style={{ background: ORANGE }} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-2xl border-2 border-[#39ff14] bg-[#39ff14]/10 p-3.5">
                    <div className={`${ANTON} text-sm tracking-wider text-[#39ff14]`}>WIN</div>
                    <div className={`${ANTON} text-[34px] leading-tight`}>{win.verdict === "in" ? goalWord(goal) : win.verdict === "out" ? "OUT" : oddsOk ? `${pct(o?.focus?.next_game?.if_win_pct)} IN` : "IN PLAY"}</div>
                    <div className="text-[13px] text-[#f5f4ec]/80">{win.verdict === "in" ? goalClinch(goal) : win.verdict === "out" ? "Still out" : `${win.paths.length} ${win.paths.length === 1 ? "way" : "ways"} to lock it →`}</div>
                  </div>
                  <div className="rounded-2xl border-2 border-[#ff7a1a] bg-[#ff7a1a]/10 p-3.5">
                    <div className={`${ANTON} text-sm tracking-wider text-[#ff7a1a]`}>LOSE</div>
                    <div className={`${ANTON} text-[34px] leading-tight`}>{loss.verdict === "in" ? goalWord(goal) : loss.verdict === "out" ? "OUT" : oddsOk ? `${pct(o?.focus?.next_game?.if_loss_pct)} IN` : "IN PLAY"}</div>
                    <div className="text-[13px] text-[#f5f4ec]/80">{loss.verdict === "out" ? (oddsOk ? `Proven. ${mine && mine.toilet_bowl_pct > 0 ? `${pct(mine.toilet_bowl_pct)} Toilet Bowl.` : ""}` : "Proven.") : loss.verdict === "in" ? (oddsOk ? "In either way" : `${goalClinch(goal)} either way`) : `${loss.paths.length} ${loss.paths.length === 1 ? "way" : "ways"} still in`}</div>
                  </div>
                </div>
              </>
            )}

            {firstSeed && (
              <>
                <h3 className={`${ANTON} mt-7 mb-2.5 text-[22px] tracking-wide uppercase`}>If {me?.name} gets in</h3>
                <div className="flex">
                  {road.map((s, i) => (
                    <div key={i} className="flex flex-1 flex-col gap-1 bg-[#121821] px-2.5 py-3" style={{ borderTop: `3px solid ${s.color}` }}>
                      <span className={`${ANTON} text-xs tracking-wider`} style={{ color: s.color }}>
                        {s.when}
                      </span>
                      <span className="text-sm font-extrabold">{s.what}</span>
                      <span className="text-xs text-[#f5f4ec]/70">{s.note}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-5">
            {goals.length > 1 && (
              <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Which race">
                <span className={`${ANTON} mr-1 text-xs tracking-widest text-[#f5f4ec]/60`}>THE RACE</span>
                {goals.map((g) => {
                  const on = g.goal === goal;
                  return (
                    <button
                      key={g.goal}
                      type="button"
                      role="tab"
                      aria-selected={on}
                      onClick={() => setPicked({ team, goal: g.goal ?? "playoffs" })}
                      className={`${ANTON} min-h-11 rounded-full px-4 text-[15px] tracking-wide uppercase`}
                      style={{ background: on ? GREEN : "transparent", color: on ? "#0b0f14" : "#f5f4ec", border: on ? `1px solid ${GREEN}` : "1px solid rgba(255,255,255,0.2)" }}
                    >
                      {GOAL_CHIP[g.goal ?? "playoffs"]}
                    </button>
                  );
                })}
              </div>
            )}
            {[
              { side: win, label: p?.opponent_id ? `If ${me?.name} wins` : "This week" },
              { side: loss, label: `If ${me?.name} loses` },
            ]
              .filter((x) => x.side && x.side.paths.length > 0)
              .map(({ side, label }) => (
                <section key={label} className="flex flex-col gap-3">
                  <h3 className={`${ANTON} m-0 text-[26px] tracking-wide uppercase`}>
                    {label}: <span className="text-[#39ff14]">the locks</span>
                  </h3>
                  <div className="grid gap-3.5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))" }}>
                    {side!.paths.map((path, i) => (
                      <PathCard key={i} path={path} n={i + 1} name={name} teamName={me?.name ?? ""} goal={goal} world={world} week={p!.week} onShare={side === win ? () => setShare(i + 1) : undefined} />
                    ))}
                  </div>
                  {side!.more_ways && <p className="m-0 text-xs text-[#f5f4ec]/65">A few rarer combinations get in too.</p>}
                </section>
              ))}

            {p && (p.race.length > 0 || p.root_for.length > 0) && (
              <div className="flex flex-wrap items-start gap-4">
                {p.root_for.length > 0 && (
                  <section className="flex min-w-0 flex-[1_1_300px] flex-col gap-2.5">
                    <div className="flex items-baseline justify-between">
                      <h3 className={`${ANTON} m-0 text-[22px] tracking-wide uppercase`}>Root for</h3>
                      <span className="text-xs text-[#f5f4ec]/70">Only what the locks need</span>
                    </div>
                    {p.root_for.map((r) => {
                      const s = resultState(r, world, p.week);
                      return (
                        <div key={`${r.winner}-${r.loser}`} className="flex flex-col gap-1 rounded-xl border border-[#39ff14]/25 bg-[#141a22] p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className={`${ANTON} text-lg uppercase`}>
                              {name(r.winner)} <span className="text-sm text-[#f5f4ec]/55">over</span> {name(r.loser)}
                            </span>
                            <span className={`${ANTON} rounded px-1.5 py-0.5 text-[11px] tracking-wide`} style={{ background: "rgba(57,255,20,0.16)", color: "#9dff86" }}>
                              {s.state === "hit" ? "✓ DONE" : s.state === "miss" ? "✗ MISSED" : s.state === "live" ? (s.lead ? "LIVE · LEADS" : "LIVE · TRAILS") : `PATH ${r.paths.join(" + ")}`}
                            </span>
                          </div>
                          <p className="m-0 text-[13px] leading-snug text-[#f5f4ec]/80">{rootWhy(r, p.race, name)}</p>
                        </div>
                      );
                    })}
                  </section>
                )}
                {p.race.length > 0 && (
                  <div className="min-w-0 flex-[1_1_300px]">
                    <Race race={p.race} name={name} world={world} week={p.week} me={team} />
                  </div>
                )}
              </div>
            )}

            {p && lockCount > 0 && (
              <button
                type="button"
                onClick={() => setShare("all")}
                className="min-h-12 self-start rounded-full bg-[#39ff14] px-5 text-[15px] font-extrabold text-[#0b0f14]"
              >
                Share {me?.name}&apos;s scenarios ↗
              </button>
            )}
            {!p && !body?.lines && (
              <p className={`${SATISFY} text-2xl text-[#ffb27a]`}>Nothing left to decide in the regular season.</p>
            )}
          </div>
        </div>
      )}
      {share !== null && (
        <ShareDialog
          shareRef={{ kind: "path", season, team_id: team, ...(goal === "playoffs" ? {} : { goal }), ...(share === "all" ? {} : { path: share }) }}
          title={`${me?.name}'s ${goal === "top_seed" ? "1 seed" : goal === "bye" ? "bye" : "playoff"} scenarios`}
          paths={share === "all" ? lockCount : 0}
          onClose={() => setShare(null)}
        />
      )}
    </div>
  );
}
