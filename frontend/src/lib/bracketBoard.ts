// The bracket drawn like a CFP projection graphic (2026-12-01, the SI
// bracket the user pointed at): seeds on the outside, lines feeding a
// box per game, a CHAMPION box at the end. The same code as the native
// app's mobile/src/lib/bracketBoard.ts (keep the two in step); the share
// picture (components/share/ShareImage.tsx) draws with it too.
//
// Any bracket shape (backend app/domain/playoffs.py bracket_spec) sorts
// into the board's pieces:
// - a bracket: a last game whose teams come up through earlier games all
//   the same way, winners (the title, a 5th-place bracket) or losers (a
//   Toilet Bowl, where losing moves you on);
// - a placement game: one that mixes them, like 3rd place (the semis'
//   losers, whose games are already the title bracket's) or a ladder's
//   "loser of 5 v 6 vs winner of 9 v 10".
// A box only shows a team once its game is settled — a real result or a
// What-If pick, never the favorite — so a projection reads as a
// projection.

import { ordinal, type BracketGame, type PlayoffWorld, type Source, type World } from "@/lib/bracketEngine";

export type BoardGame = {
  code: string;
  bracket: "winners" | "consolation";
  round: number;
  label: string;
  sources: [Source, Source];
  places: [number, number] | null;
  weeks: number[];
  toilet_bowl: boolean;
  a: number | null;
  b: number | null;
  seedA: number | null;
  seedB: number | null;
  winner: number | null;
  loser: number | null;
  /** A real result or a What-If pick: only then does a box show who came through. */
  settled: boolean;
  /** The real game's teams and running score (summed over its weeks), once the bracket is live. */
  team_a_id?: number | null;
  team_b_id?: number | null;
  score_a?: number | null;
  score_b?: number | null;
};

export function boardGames(w: World): BoardGame[] {
  return w.games.map((g: BracketGame) => ({ ...g, settled: g.decided === "real" || g.decided === "pick" }));
}

/** The world the board draws when nobody's changed anything: seeds as
 *  the standings stand today (unplayed games left out), not projected. */
export function todayWorld(world: PlayoffWorld): PlayoffWorld {
  return { ...world, schedule: world.schedule.filter((g) => g.played) };
}

export function lastPlayedWeek(world: PlayoffWorld): number | null {
  const weeks = world.schedule.filter((g) => g.played).map((g) => g.week);
  return weeks.length ? Math.max(...weeks) : null;
}

export function weeksShort(weeks: number[]): string {
  if (!weeks.length) return "";
  return weeks.length === 1 ? `Wk ${weeks[0]}` : `Wk ${weeks[0]}–${weeks[weeks.length - 1]}`;
}

export type Tone = "glory" | "plain" | "shame";
export type Tree = { root: BoardGame; take: "winner" | "loser"; title: string; endLabel: string; tone: Tone };

/** The board's brackets (the title one first) and placement games. */
export function boardSections(games: BoardGame[]): { trees: Tree[]; placements: BoardGame[] } {
  const byCode = new Map(games.map((g) => [g.code, g]));
  const fed = new Set(games.flatMap((g) => g.sources.flatMap((s) => (s.kind === "seed" ? [] : [s.code]))));
  const roots = games
    .filter((g) => !fed.has(g.code))
    .sort((x, y) => (x.bracket === y.bracket ? 0 : x.bracket === "winners" ? -1 : 1) || (x.places?.[0] ?? 99) - (y.places?.[0] ?? 99));
  const claimed = new Set<string>();
  const trees: Tree[] = [];
  const placements: BoardGame[] = [];

  for (const root of roots) {
    const kinds = new Set(root.sources.filter((s) => s.kind !== "seed").map((s) => s.kind));
    const take = kinds.has("loser") ? "loser" : "winner";
    const members: string[] = [];
    const ok = kinds.size <= 1 && collect(root, take, byCode, claimed, members);
    if (!ok) {
      placements.push(root);
      continue;
    }
    for (const code of [root.code, ...members]) claimed.add(code);
    const first = root.places?.[0];
    if (root.bracket === "winners" && first === 1) trees.push({ root, take, title: "Championship", endLabel: "Champion", tone: "glory" });
    else if (take === "loser" || root.toilet_bowl) trees.push({ root, take, title: "Toilet bowl", endLabel: "Toilet bowl", tone: "shame" });
    else if (first) trees.push({ root, take, title: `${ordinal(first)} place bracket`, endLabel: `${ordinal(first)} place`, tone: "plain" });
    else trees.push({ root, take, title: root.label, endLabel: root.label, tone: "plain" });
  }
  // A game that only feeds placement games still gets shown.
  for (const g of games) {
    if (!claimed.has(g.code) && !placements.includes(g)) placements.push(g);
  }
  placements.sort((x, y) => x.round - y.round || (x.places?.[0] ?? 99) - (y.places?.[0] ?? 99));
  return { trees, placements };
}

function collect(g: BoardGame, take: string, byCode: Map<string, BoardGame>, claimed: Set<string>, out: string[]): boolean {
  for (const s of g.sources) {
    if (s.kind === "seed") continue;
    const child = byCode.get(s.code);
    if (!child || s.kind !== take || claimed.has(child.code)) return false;
    out.push(child.code);
    if (!collect(child, take, byCode, claimed, out)) return false;
  }
  return true;
}

export function placementTitle(g: BoardGame): string {
  return g.places ? `${ordinal(g.places[0])} place` : g.label;
}

/** Who a placement game's side is, in words: the team once it's known,
 *  or where it comes from ("Loser of 5 Bailey v 6 Ian"). */
export function sideText(g: BoardGame, i: 0 | 1, byCode: Map<string, BoardGame>, name: (team: number) => string): string {
  const team = i === 0 ? g.a : g.b;
  const seed = i === 0 ? g.seedA : g.seedB;
  const src = g.sources[i];
  if (src.kind === "seed") return team !== null ? `${seed ?? src.seed} ${name(team)}` : `Seed ${src.seed}`;
  const from = byCode.get(src.code);
  if (from?.settled && team !== null) return `${seed ? `${seed} ` : ""}${name(team)}`;
  const who = from && from.a !== null && from.b !== null ? `${from.seedA ?? ""} ${name(from.a)} v ${from.seedB ?? ""} ${name(from.b)}`.replace(/\s+/g, " ").trim() : (from?.label ?? src.code);
  return `${src.kind === "winner" ? "Winner" : "Loser"} of ${who}`;
}

// ---------------------------------------------------------------- layout
export type Geometry = {
  cardW: number;
  cardH: number;
  slotW: number;
  slotH: number;
  endW: number;
  endH: number;
  /** Between the two teams of a game, and between games. */
  gapIn: number;
  gapOut: number;
  connW: number;
  stubW: number;
  /** Two-sided only: the line from each half into the end box. */
  lineGap?: number;
};
// `plays`/`side`: the game the box's team plays next and which side of it
// (for its live score); `code` on a line: the game it carries into.
export type LaidBox = { key: string; kind: "seed" | "slot"; x: number; y: number; w: number; h: number; team: number | null; seed: number | null; label: string; plays: string | null; side: 0 | 1 | null; from: string | null };
export type Conn = { x: number; y: number; w: number; h: number; open: "left" | "right"; code: string };
export type Stub = { x: number; y: number; w: number; code: string };
export type Layout = { w: number; h: number; boxes: LaidBox[]; conns: Conn[]; stubs: Stub[]; end: { x: number; y: number; w: number; h: number; team: number | null; seed: number | null } };

type Node =
  | { kind: "seed"; team: number | null; seed: number | null; consumer: BoardGame; side: 0 | 1 }
  | { kind: "game"; game: BoardGame; take: "winner" | "loser"; children: [Node, Node]; consumer: BoardGame | null; side: 0 | 1 | null };

function node(src: Source, consumer: BoardGame, i: 0 | 1, byCode: Map<string, BoardGame>): Node {
  if (src.kind === "seed") return { kind: "seed", team: i === 0 ? consumer.a : consumer.b, seed: i === 0 ? consumer.seedA : consumer.seedB, consumer, side: i };
  const g = byCode.get(src.code)!;
  return { kind: "game", game: g, take: src.kind, children: [node(g.sources[0], g, 0, byCode), node(g.sources[1], g, 1, byCode)], consumer, side: i };
}

function seedOf(g: BoardGame, team: number | null): number | null {
  return team === null ? null : team === g.a ? g.seedA : team === g.b ? g.seedB : null;
}

function through(g: BoardGame, take: "winner" | "loser"): number | null {
  return g.settled ? (take === "winner" ? g.winner : g.loser) : null;
}

/** Lays out one side read left to right, its last box at the far right. */
function side(top: Node, g: Geometry, base: number, end: { w: number; h: number } | null) {
  const boxes: LaidBox[] = [];
  const conns: Conn[] = [];
  const stubs: Stub[] = [];
  const col = (n: Node) => (n.kind === "seed" ? n.consumer.round - base : n.game.round - base + 1);
  const last = col(top);
  const width = (c: number) => (c === 0 ? g.cardW : g.slotW);
  const colX = [0];
  for (let c = 1; c <= last; c++) colX[c] = colX[c - 1] + width(c - 1) + g.connW + g.stubW;

  const leafTop = new Map<Node, number>();
  let cursor = 0;
  let prevParent: Node | null | undefined;
  const walk = (n: Node, parent: Node | null) => {
    if (n.kind === "seed") {
      if (prevParent !== undefined) cursor += parent === prevParent ? g.gapIn : g.gapOut;
      leafTop.set(n, cursor);
      cursor += g.cardH;
      prevParent = parent;
      return;
    }
    walk(n.children[0], n);
    walk(n.children[1], n);
  };
  walk(top, null);

  let endBox: Layout["end"] | null = null;
  const place = (n: Node, isTop: boolean): number => {
    const c = col(n);
    if (n.kind === "seed") {
      const y = leafTop.get(n)!;
      boxes.push({ key: `s${n.consumer.code}-${n.seed}`, kind: "seed", x: colX[c], y, w: width(c), h: g.cardH, team: n.team, seed: n.seed, label: "", plays: n.consumer.code, side: n.side, from: null });
      return y + g.cardH / 2;
    }
    const [c0, c1] = n.children.map((ch) => place(ch, false));
    const mid = (c0 + c1) / 2;
    const right = Math.max(...n.children.map((ch) => colX[col(ch)] + width(col(ch))));
    conns.push({ x: right, y: c0 - 1, w: g.connW, h: c1 - c0 + 2, open: "left", code: n.game.code });
    stubs.push({ x: right + g.connW, y: mid - 1, w: colX[c] - right - g.connW, code: n.game.code });
    const team = through(n.game, n.take);
    if (isTop && end) {
      endBox = { x: colX[c], y: mid - end.h / 2, w: end.w, h: end.h, team, seed: seedOf(n.game, team) };
    } else {
      boxes.push({ key: `g${n.game.code}`, kind: "slot", x: colX[c], y: mid - g.slotH / 2, w: g.slotW, h: g.slotH, team, seed: seedOf(n.game, team), label: `${weeksShort(n.game.weeks)} ${n.take}`, plays: n.consumer?.code ?? null, side: n.side, from: n.game.code });
    }
    return mid;
  };
  const center = place(top, true);
  const topW = end ? end.w : top.kind === "seed" ? width(last) : g.slotW;
  const ys = [...boxes.map((b) => [b.y, b.y + b.h]), ...(endBox ? [[(endBox as Layout["end"]).y, (endBox as Layout["end"]).y + (endBox as Layout["end"]).h]] : [])].flat();
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const shift = (dy: number) => {
    for (const b of boxes) b.y += dy;
    for (const k of conns) k.y += dy;
    for (const s of stubs) s.y += dy;
    if (endBox) (endBox as Layout["end"]).y += dy;
  };
  shift(-minY);
  return { boxes, conns, stubs, end: endBox as Layout["end"] | null, w: colX[last] + topW, h: maxY - minY, center: center - minY, shift };
}

function rootNodes(tree: Tree, games: BoardGame[]): { top: Node; base: number } {
  const byCode = new Map(games.map((x) => [x.code, x]));
  const top: Node = { kind: "game", game: tree.root, take: tree.take, children: [node(tree.root.sources[0], tree.root, 0, byCode), node(tree.root.sources[1], tree.root, 1, byCode)], consumer: null, side: null };
  let base = tree.root.round;
  const visit = (n: Node) => {
    if (n.kind === "seed") base = Math.min(base, n.consumer.round);
    else n.children.forEach(visit);
  };
  visit(top);
  return { top, base };
}

/** Read left to right, the end box on the right (the app, the side brackets). */
export function oneSided(tree: Tree, games: BoardGame[], g: Geometry): Layout {
  const { top, base } = rootNodes(tree, games);
  const s = side(top, g, base, { w: g.endW, h: g.endH });
  return { w: s.w, h: s.h, boxes: s.boxes, conns: s.conns, stubs: s.stubs, end: s.end! };
}

/** The title game in the middle, each half feeding it from its side (the web, the share picture). */
export function twoSided(tree: Tree, games: BoardGame[], g: Geometry): Layout {
  const { top, base } = rootNodes(tree, games);
  if (top.kind !== "game") throw new Error("unreachable");
  const [left, right] = top.children.map((n) => side(n, g, base, null));
  const mid = Math.max(left.center, right.center, g.endH / 2);
  left.shift(mid - left.center);
  right.shift(mid - right.center);
  const h = Math.max(left.h + mid - left.center, right.h + mid - right.center, mid + g.endH / 2);
  const lineGap = g.lineGap ?? 24;
  const half = Math.max(left.w, right.w);
  const total = 2 * (half + lineGap) + g.endW;
  const endX = half + lineGap;
  const flipX = (x: number, w: number) => total - x - w;
  const team = through(tree.root, tree.take);
  return {
    w: total,
    h,
    boxes: [...left.boxes, ...right.boxes.map((b) => ({ ...b, key: `r${b.key}`, x: flipX(b.x, b.w) }))],
    conns: [...left.conns, ...right.conns.map((k) => ({ ...k, x: flipX(k.x, k.w), open: "right" as const }))],
    stubs: [
      ...left.stubs,
      ...right.stubs.map((s) => ({ ...s, x: flipX(s.x, s.w) })),
      { x: left.w, y: mid - 1, w: endX - left.w, code: tree.root.code },
      { x: endX + g.endW, y: mid - 1, w: total - right.w - endX - g.endW, code: tree.root.code },
    ],
    end: { x: endX, y: mid - g.endH / 2, w: g.endW, h: g.endH, team, seed: seedOf(tree.root, team) },
  };
}

// ---------------------------------------------------------------- living
/** A game being played for real right now: both real teams in, a score
 *  on the board, no winner yet. */
export function isLive(g: BoardGame): boolean {
  return !g.settled && g.team_a_id != null && g.team_a_id === g.a && g.team_b_id === g.b && ((g.score_a ?? 0) > 0 || (g.score_b ?? 0) > 0);
}

/** The team's running score in the game it's playing, if that game is live. */
export function liveScore(box: LaidBox, byCode: Map<string, BoardGame>): number | null {
  const g = box.plays ? byCode.get(box.plays) : undefined;
  if (!g || !isLive(g) || box.team === null || (box.side === 0 ? g.a : g.b) !== box.team) return null;
  return (box.side === 0 ? g.score_a : g.score_b) ?? null;
}

/** A team's road through a bracket: the game it plays in it and every
 *  game after, up to the end (what lights up when it's traced). */
export function roadOf(tree: Tree, games: BoardGame[], team: number): Set<string> {
  const byCode = new Map(games.map((g) => [g.code, g]));
  const parent = new Map<string, string>();
  const inTree = new Set<string>([tree.root.code]);
  const walk = (g: BoardGame) => {
    for (const s of g.sources) {
      if (s.kind === "seed") continue;
      parent.set(s.code, g.code);
      inTree.add(s.code);
      walk(byCode.get(s.code)!);
    }
  };
  walk(tree.root);
  // Its latest game in this bracket, then on up.
  const mine = games.filter((g) => inTree.has(g.code) && (g.a === team || g.b === team)).sort((x, y) => y.round - x.round)[0];
  const road = new Set<string>();
  let at: string | undefined = mine?.code;
  while (at) {
    road.add(at);
    at = parent.get(at);
  }
  return road;
}
