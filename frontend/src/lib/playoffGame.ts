import type { MatchupPlayoffGame, PlayoffGame, YourWeekMatchup } from "@/lib/api";

// Same as mobile/src/lib/playoffGame.ts — change the two together.
// A playoff round can span weeks (the Weekend League plays two-week
// rounds), decided on the combined score. Real report, 2026-12-13: week
// one of a semifinal showed "0% / 100%" and read as a loss. The backend
// (app/domain/playoff_game.py) sends the whole game; this turns it into
// what the cards show — the combined score big (the user's call,
// 2026-12-15), the game's projections, and "Semifinal · Week 1 of 2".

export type GameView = {
  game: PlayoffGame | null;
  myScore: number | null;
  oppScore: number | null;
  myProjected: number;
  oppProjected: number;
  // Not the game's last week: nobody has won or lost yet.
  halftime: boolean;
  // "Semifinal · Week 1 of 2", or null for a one-week game.
  roundLabel: string | null;
  // This week's own score, once earlier weeks are in the total.
  weekLine: string | null;
};

const fmt = (n: number | null | undefined) => (n ?? 0).toFixed(1);

export function multiWeek<T extends { legs: number; leg: number | null }>(g: T | null | undefined): T | null {
  return g && g.legs > 1 && g.leg ? g : null;
}

export function roundLabel(g: { label: string; leg: number | null; legs: number }): string {
  return `${g.label} · Week ${g.leg} of ${g.legs}`;
}

export function gameView(m: YourWeekMatchup): GameView {
  const g = multiWeek(m.playoff_game);
  if (!g) {
    return {
      game: null,
      myScore: m.my_score,
      oppScore: m.opponent_score,
      myProjected: m.my_projected_total,
      oppProjected: m.opponent_projected_total,
      halftime: false,
      roundLabel: null,
      weekLine: null,
    };
  }
  return {
    game: g,
    myScore: g.my_total,
    oppScore: g.opponent_total,
    myProjected: g.my_projected_total,
    oppProjected: g.opponent_projected_total,
    halftime: (g.leg ?? 0) < g.legs,
    roundLabel: roundLabel(g),
    weekLine: (g.leg ?? 1) > 1 ? `Week ${g.leg}: ${fmt(m.my_score)}–${fmt(m.opponent_score)}` : null,
  };
}

// "Halftime · you trail by 12.0" for a finished week that isn't the end of the game.
export function halftimeLine(mine: number, theirs: number, opponent: string): string {
  if (mine === theirs) return `Dead even with ${opponent}`;
  return mine > theirs ? `You lead ${opponent} by ${fmt(mine - theirs)}` : `You trail ${opponent} by ${fmt(theirs - mine)}`;
}

export function matchupGame(g: MatchupPlayoffGame | null | undefined): MatchupPlayoffGame | null {
  return multiWeek(g);
}
