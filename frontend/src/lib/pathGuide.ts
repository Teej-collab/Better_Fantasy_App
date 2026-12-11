// Your Path's locks in words (2026-12-01): the paths from GET
// /seasons/{season}/playoffs/paths (backend app/domain/playoff_paths.py)
// turned into the scenario cards' rows and verdicts, each result's live
// state on game day, and the points race with this week's points added.
// The same code as the native app's mobile/src/lib/pathGuide.ts; keep the
// two in step. The share picture (components/share/ShareImage.tsx) uses it too.

import type { PlayoffWorld, SpecGame } from "@/lib/bracketEngine";

export type PathResult = { winner: number; loser: number };
export type TeamPath = { kind: "lock" | "points"; results: PathResult[]; top: number | null; record: string; seed: [number, number] | null };
export type PathSide = { verdict: "in" | "out" | "paths" | "open"; paths: TeamPath[]; more_ways: boolean; seed?: [number, number] | null };
export type RootFor = { winner: number; loser: number; paths: number[]; instead?: { winner: number; paths: number[] } };
export type RaceRow = { team_id: number; points_for: number; gap: number; joins: "win" | "loss" | "either" };
export type Goal = "playoffs" | "bye" | "top_seed";
export type TeamPaths = {
  /** Which race these paths are for (2026-12-07): a playoff spot, a bye, the 1 seed. */
  goal?: Goal;
  week: number;
  last_week: boolean;
  team_id: number;
  opponent_id: number | null;
  record: string;
  points_for: number;
  byes: number;
  win?: PathSide;
  loss?: PathSide;
  any?: PathSide;
  root_for: RootFor[];
  race: RaceRow[];
  /** The bye and 1-seed races still open this week, as their own paths. */
  goals?: TeamPaths[];
};
export type ScenarioLines = { status: "clinched" | "eliminated" | "alive"; lines: string[] };
export type PathsResponse = { season: number; paths: TeamPaths | null; lines: ScenarioLines | null };

export function pathKind(p: TeamPath): string {
  if (p.kind === "lock") return "The clean lock. No tiebreaker.";
  return p.top === 1 ? "One spot, decided on points." : `${p.top} spots, decided on points.`;
}

/** The card's numbered rows: each result, then the points condition. */
export function pathRows(p: TeamPath, name: (team: number) => string): { text: string; result: PathResult | null }[] {
  const rows: { text: string; result: PathResult | null }[] = p.results.map((r) => ({ text: `${name(r.winner)} beats ${name(r.loser)}`, result: r }));
  if (p.kind === "points") {
    rows.push({
      text: p.top === 1 ? `Most points for of every team that ends ${p.record}` : `Top ${p.top} in points for of every team that ends ${p.record}`,
      result: null,
    });
  }
  return rows;
}

/** Who a seed plays first: another seed, a bye, or nothing known. */
type SeedGame = Pick<SpecGame, "bracket" | "sources">;

export function firstOpponent(seed: number, games: SeedGame[]): { seed: number } | "bye" | null {
  const first = games.find((g) => g.bracket === "winners" && g.sources.some((s) => s.kind === "seed" && s.seed === seed));
  if (!first) return null;
  const other = first.sources.find((s) => !(s.kind === "seed" && s.seed === seed));
  return other?.kind === "seed" ? { seed: other.seed } : "bye";
}

/** "4 SEED · VS THE 1 SEED", "3 OR 4 SEED", "1 SEED · FIRST-ROUND BYE". */
export function seedText(seed: [number, number] | null | undefined, games: SeedGame[]): string {
  if (!seed) return "";
  const [lo, hi] = seed;
  if (lo !== hi) return hi - lo === 1 ? `${lo} OR ${hi} SEED` : `${lo}–${hi} SEED`;
  const opp = firstOpponent(lo, games);
  if (opp === "bye") return `${lo} SEED · FIRST-ROUND BYE`;
  return opp ? `${lo} SEED · VS THE ${opp.seed} SEED` : `${lo} SEED`;
}

export function weeksText(weeks: number[]): string {
  if (!weeks.length) return "";
  return weeks.length > 1 ? `WK ${weeks[0]}–${weeks[weeks.length - 1]}` : `WK ${weeks[0]}`;
}

export type ResultState = { state: "hit" | "miss" | "live" | "upcoming"; lead: boolean | null };

/** Where a needed result stands right now, from the world's schedule. */
export function resultState(r: PathResult, world: PlayoffWorld, week: number): ResultState {
  const g = world.schedule.find(
    (x) => x.week === week && ((x.home_team_id === r.winner && x.away_team_id === r.loser) || (x.home_team_id === r.loser && x.away_team_id === r.winner)),
  );
  if (!g) return { state: "upcoming", lead: null };
  const mine = g.home_team_id === r.winner ? g.home_score : g.away_score;
  const theirs = g.home_team_id === r.winner ? g.away_score : g.home_score;
  if (g.played) return { state: mine > theirs ? "hit" : "miss", lead: null };
  if (mine > 0 || theirs > 0) return { state: "live", lead: mine > theirs };
  return { state: "upcoming", lead: null };
}

/** This week's points so far, for the live points race. */
export function weekPoints(world: PlayoffWorld, week: number, team: number): number {
  const g = world.schedule.find((x) => x.week === week && !x.played && (x.home_team_id === team || x.away_team_id === team));
  if (!g) return 0;
  return g.home_team_id === team ? g.home_score : g.away_score;
}

/** Why a root-for result matters, in a line. */
export function rootWhy(r: RootFor, race: RaceRow[], name: (team: number) => string): string {
  const rival = race.find((x) => x.team_id === r.loser);
  const label = r.paths.length > 1 ? `Paths ${r.paths.join(" and ")} need it.` : `Path ${r.paths[0]} needs it.`;
  const parts = [label];
  if (rival) {
    const gap = Math.abs(rival.gap).toFixed(1);
    parts.push(`Knocks ${name(r.loser)} out of the points race (${rival.gap >= 0 ? `${gap} back` : `${gap} ahead`}).`);
  }
  if (r.instead) parts.push(`${name(r.instead.winner)} winning instead opens Path ${r.instead.paths.join(" and ")}.`);
  return parts.join(" ");
}

/** The races a team can pick between (a playoff spot first, unless it's
 * already won), with each one's paths. */
export function goalsOf(p: TeamPaths | null): TeamPaths[] {
  if (!p) return [];
  const sides = [p.win, p.loss, p.any].filter(Boolean) as PathSide[];
  const settled = sides.length > 0 && sides.every((s) => s.verdict === "in");
  return [...(settled ? [] : [{ ...p, goal: "playoffs" as Goal }]), ...(p.goals ?? [])];
}

export const GOAL_CHIP: Record<Goal, string> = { playoffs: "Get in", bye: "The bye", top_seed: "The 1 seed" };

/** A goal's verdict word: "IN", "BYE", "1 SEED". */
export function goalWord(goal: Goal | undefined): string {
  return goal === "top_seed" ? "1 SEED" : goal === "bye" ? "BYE" : "IN";
}

/** The card's verdict: "LORENZO IN", "LORENZO: 1 SEED". */
export function goalVerdict(goal: Goal | undefined, team: string): string {
  return !goal || goal === "playoffs" ? `${team} in` : `${team}: ${goalWord(goal)}`;
}

/** What a win or a loss clinches outright. */
export function goalClinch(goal: Goal | undefined): string {
  return goal === "top_seed" ? "Clinches the 1 seed" : goal === "bye" ? "Clinches a bye" : "Clinches a spot";
}
