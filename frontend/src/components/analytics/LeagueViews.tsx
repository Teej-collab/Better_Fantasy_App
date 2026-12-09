import Link from "next/link";

import { ANTON, ELITE, EliteCard } from "@/components/elite/Elite";
import type { SeasonAnalytics, TeamAnalytics } from "@/lib/analyticsTypes";

import { Big, Body, Diverging, FLEX_COLORS, GREEN, Kicker, Meter, Mono, ordinal, record, Section, signed, Stacked, Sub, Swatch } from "./kit";

const ownerName = (t: TeamAnalytics) => t.owner_name ?? t.team_name;
const nameOf = (data: SeasonAnalytics, id: number) => {
  const t = data.teams.find((x) => x.team_id === id);
  return t ? ownerName(t) : "—";
};

function heat(v: number, top: boolean) {
  if (top && v > 0) return { background: GREEN, color: "#06110a", fontWeight: 700, boxShadow: "0 0 14px rgba(57,255,20,.5)" };
  if (v >= 0) return { background: `rgba(57,255,20,${(0.1 + (0.3 * Math.min(v, 200)) / 200).toFixed(2)})`, color: "#ffffff" };
  return { background: `rgba(255,255,255,${(0.03 + (0.1 * Math.min(-v, 200)) / 200).toFixed(3)})`, color: ELITE.soft };
}

/** Every team's positions against the league, FLEX habits, touchdowns and NFL stacks. */
export function LeagueView({ data, myTeamId, teamHref }: { data: SeasonAnalytics; myTeamId: number | null; teamHref: (teamId: number) => string }) {
  const teams = data.teams.filter((t) => t.positions.length);
  const counts = new Map<string, number>();
  for (const t of teams) if (t.carried_by) counts.set(t.carried_by, (counts.get(t.carried_by) ?? 0) + 1);
  const flexSlot = data.flex_slots[0] ?? null;
  const flexRows = flexSlot
    ? teams.map((t) => ({ t, f: t.flex.find((f) => f.slot === flexSlot)! })).filter((x) => x.f && x.f.starts).sort((a, b) => b.f.points - a.f.points)
    : [];
  const tdRows = teams.filter((t) => t.touchdowns).sort((a, b) => b.touchdowns!.share - a.touchdowns!.share);
  const tdMax = Math.max(1, ...tdRows.map((t) => t.touchdowns!.share));
  const stacks = teams.filter((t) => t.nfl_teams?.top[0]?.share).sort((a, b) => (b.nfl_teams!.top[0].share ?? 0) - (a.nfl_teams!.top[0].share ?? 0)).slice(0, 6);
  const mineStyle = (id: number) => ({ color: id === myTeamId ? GREEN : ELITE.cream });

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap gap-1.5">
        {[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([pos, n]) => (
          <span key={pos} className="rounded-full px-2.5 py-1 font-mono text-[11px]" style={{ background: "rgba(255,255,255,.08)" }}>{`${pos}-carried ${n}`}</span>
        ))}
      </div>
      <Section title="Who carried who" aside="vs league avg">
        <Body small>Each position’s points against the league’s average team. The lit cell is what carried them. Click a team to open its season.</Body>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] border-separate border-spacing-[3px]">
            <thead>
              <tr>
                <th className="text-left"><Kicker>Team</Kicker></th>
                {data.positions.map((p) => (
                  <th key={p} className="font-mono text-[11px] font-semibold" style={{ color: ELITE.soft }}>{p}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {teams.map((t) => (
                <tr key={t.team_id}>
                  <td className="pr-2">
                    <Link href={teamHref(t.team_id)} className="flex min-h-11 flex-col justify-center hover:underline">
                      <span className="text-[13px] font-semibold" style={mineStyle(t.team_id)}>{ownerName(t)}</span>
                      <span className="max-w-[140px] truncate text-[11px]" style={{ color: ELITE.soft }}>{t.team_name}</span>
                    </Link>
                  </td>
                  {data.positions.map((p) => {
                    const v = t.positions.find((x) => x.position === p)?.vs_league ?? 0;
                    return (
                      <td key={p} className="h-11 rounded-lg text-center font-mono text-[12px]" style={heat(v, p === t.carried_by)}>
                        {`${v >= 0 ? "+" : "−"}${Math.round(Math.abs(v))}`}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <div className="grid min-w-0 gap-4 lg:grid-cols-3">
        {flexRows.length > 0 && (
          <Section title="FLEX habits" aside="starts by position">
            <div className="flex gap-4 text-[12px]">
              {["RB", "TE", "WR"].map((p) => (
                <span key={p} className="flex items-center gap-1.5"><Swatch color={FLEX_COLORS[p]} />{p}</span>
              ))}
            </div>
            {flexRows.map(({ t, f }) => (
              <div key={t.team_id} className="flex min-h-7 items-center gap-3">
                <span className="w-20 truncate text-[13px] font-semibold" style={mineStyle(t.team_id)}>{ownerName(t)}</span>
                <div className="min-w-0 flex-1">
                  <Stacked height={14} parts={f.by_position.map((b) => ({ value: b.starts, color: FLEX_COLORS[b.position] ?? "rgba(255,255,255,.5)" }))} />
                </div>
                <Mono className="w-14 text-right">{f.points.toFixed(1)}</Mono>
              </div>
            ))}
          </Section>
        )}
        {tdRows.length > 0 && (
          <Section title="Touchdown-dependent" aside="share of points">
            <Body small>How much of each team’s starting points came from touchdowns. The higher it runs, the more a cold week stings.</Body>
            {tdRows.map((t) => (
              <div key={t.team_id} className="flex min-h-7 items-center gap-3">
                <span className="w-20 truncate text-[13px] font-semibold" style={mineStyle(t.team_id)}>{ownerName(t)}</span>
                <Meter pct={(t.touchdowns!.share / tdMax) * 100} lit={t.team_id === myTeamId} />
                <Mono className="w-14 text-right">{`${t.touchdowns!.share.toFixed(1)}%`}</Mono>
              </div>
            ))}
          </Section>
        )}
        {stacks.length > 0 && (
          <Section title="NFL stacks" aside="top team · share">
            <div className="grid grid-cols-2 gap-2">
              {stacks.map((t, i) => (
                <Sub key={t.team_id} lit={i === 0}>
                  <Kicker>{ownerName(t)}</Kicker>
                  <span className={`${ANTON} text-3xl`}>{t.nfl_teams!.top[0].team}</span>
                  <Mono dim className="text-[12px]">{`${t.nfl_teams!.top[0].share?.toFixed(1)}% of the points`}</Mono>
                </Sub>
              ))}
            </div>
          </Section>
        )}
      </div>
    </div>
  );
}

/** League-wide lineup decisions. */
export function LineupsView({ data, myTeamId }: { data: SeasonAnalytics; myTeamId: number | null }) {
  const lined = data.teams.filter((t) => t.lineup && t.lineup.efficiency !== null);
  if (!lined.length) return <Body>This league’s lineups are set automatically (best ball), so there are no lineup decisions to grade.</Body>;
  const ranking = [...lined].sort((a, b) => (b.lineup!.efficiency ?? 0) - (a.lineup!.efficiency ?? 0));
  const effs = ranking.map((t) => t.lineup!.efficiency ?? 0);
  const floor = Math.max(0, Math.floor((Math.min(...effs) - 5) / 5) * 5);
  const losses = lined.flatMap((t) => t.lineup!.bench_losses.map((b) => ({ ...b, team_id: t.team_id })));
  const worst = losses.length ? losses.reduce((a, b) => (b.best - b.opp_score > a.best - a.opp_score ? b : a)) : null;
  const totalLosses = data.teams.reduce((a, t) => a + (t.luck.record?.losses ?? 0), 0);
  const gut = data.teams.filter((t) => t.gut).sort((a, b) => b.gut!.net - a.gut!.net);
  const gutMax = Math.max(1, ...gut.map((t) => Math.abs(t.gut!.net)));
  const deadTotal = data.teams.reduce((a, t) => a + (t.dead_starts?.count ?? 0), 0);
  const deadMost = [...data.teams].filter((t) => t.dead_starts?.count).sort((a, b) => b.dead_starts!.count - a.dead_starts!.count)[0];
  const shs = data.teams.filter((t) => t.players.should_have_started).map((t) => ({ ...t.players.should_have_started!, team_id: t.team_id })).sort((a, b) => b.points - a.points).slice(0, 6);
  const mineStyle = (id: number) => ({ color: id === myTeamId ? GREEN : ELITE.cream });

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-4">
        {worst && (
          <EliteCard tone="green" className="flex min-w-0 flex-col gap-3 p-5">
            <Kicker lit>The one that hurt most</Kicker>
            <Body>{`${nameOf(data, worst.team_id)}, week ${worst.week}. Lost ${worst.score.toFixed(1)}–${worst.opp_score.toFixed(1)} with a ${worst.best.toFixed(1)} lineup sitting on the bench.`}</Body>
            <div className="grid grid-cols-3 gap-2">
              <div><Kicker>Scored</Kicker><Big size={30}>{worst.score.toFixed(1)}</Big></div>
              <div><Kicker>Opponent</Kicker><Big size={30}>{worst.opp_score.toFixed(1)}</Big></div>
              <div><Kicker>Could have</Kicker><Big size={30} lit>{worst.best.toFixed(1)}</Big></div>
            </div>
          </EliteCard>
        )}
        <Section title="The ranking" aside="of best lineup · left on bench">
          {ranking.map((t, i) => (
            <div key={t.team_id} className="flex min-h-8 items-center gap-3">
              <Mono dim className="w-6">{i > 0 && effs[i] === effs[i - 1] ? ranking.findIndex((x) => x.lineup!.efficiency === effs[i]) + 1 : i + 1}</Mono>
              <span className="w-20 truncate text-[13px] font-semibold" style={mineStyle(t.team_id)}>{nameOf(data, t.team_id)}</span>
              <Meter pct={(((t.lineup!.efficiency ?? 0) - floor) / (100 - floor)) * 100} lit={t.team_id === myTeamId} />
              <Mono className="w-14 text-right">{`${t.lineup!.efficiency?.toFixed(1)}%`}</Mono>
              <Mono dim className="w-10 text-right">{Math.round(t.lineup!.left_on_bench)}</Mono>
            </div>
          ))}
          <Body small>{`Bars start at ${floor}%. In ${losses.length} of the league’s ${totalLosses} losses, the loser’s bench had the win.`}</Body>
        </Section>
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        {gut.length > 0 && (
          <Section title="Gut vs projections" aside="net pts">
            <Body small>Every week a manager’s lineup differed from the one the projections would set: what the manager’s lineup scored minus what the projections’ would have.</Body>
            {gut.map((t) => (
              <div key={t.team_id} className="flex min-h-8 items-center gap-3">
                <span className="w-20 truncate text-[13px] font-semibold" style={mineStyle(t.team_id)}>{nameOf(data, t.team_id)}</span>
                <Diverging value={t.gut!.net} max={gutMax} />
                <Mono lit={t.gut!.net > 0} className="w-14 text-right">{signed(t.gut!.net)}</Mono>
              </div>
            ))}
            {deadMost && <Body small>{`${deadTotal} starters didn’t play this season. ${nameOf(data, deadMost.team_id)} had the most: ${deadMost.dead_starts!.count}.`}</Body>}
          </Section>
        )}
        {shs.length > 0 && (
          <Section title="Should have started">
            <Body small>Points a benched player scored in the weeks the best lineup needed that player.</Body>
            {shs.map((s) => (
              <div key={`${s.team_id}-${s.name}`} className="flex min-h-11 items-center gap-3 border-t border-white/[0.08]">
                <span className={`${ANTON} w-9 text-lg`} style={{ color: ELITE.soft }}>{s.position ?? "—"}</span>
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{s.name}</div>
                  <Body small>{`${nameOf(data, s.team_id)}’s bench · ${s.weeks} weeks`}</Body>
                </div>
                <Big size={22}>{s.points.toFixed(1)}</Big>
              </div>
            ))}
          </Section>
        )}
      </div>
    </div>
  );
}

/** League-wide luck, with the full schedule-swap grid. */
export function LuckView({ data, myTeamId }: { data: SeasonAnalytics; myTeamId: number | null }) {
  const games = (t: TeamAnalytics) => (t.luck.record ? t.luck.record.wins + t.luck.record.losses + t.luck.record.ties : 0);
  const rows = data.teams
    .filter((t) => t.luck.all_play && t.luck.record && t.luck.wins_above_expected !== null)
    .map((t) => ({ t, wins: t.luck.record!.wins + t.luck.record!.ties / 2, earned: (t.luck.all_play!.pct / 100) * games(t), luck: t.luck.wins_above_expected! }))
    .sort((a, b) => b.luck - a.luck);
  if (!rows.length) return <Body>No head-to-head games finished yet.</Body>;
  const n = Math.max(1, ...rows.map((r) => games(r.t)));
  const pct = (w: number) => `${(w / n) * 100}%`;
  const lucky = rows[0];
  const unlucky = rows.at(-1)!;
  const order = data.teams.filter((t) => t.schedule);
  const winsWith = (t: TeamAnalytics, schedId: number) => t.schedule!.by_schedule.find((s) => s.team_id === schedId)?.wins ?? 0;
  const close = data.teams.filter((t) => t.close_games.wins + t.close_games.losses > 0);
  const clutch = [...close].sort((a, b) => b.close_games.wins - b.close_games.losses - (a.close_games.wins - a.close_games.losses))[0];
  const mineStyle = (id: number) => ({ color: id === myTeamId ? GREEN : ELITE.cream });

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="grid min-w-0 gap-4 sm:grid-cols-3">
        <EliteCard tone="green" className="flex flex-col gap-1 p-5">
          <Kicker lit>Luckiest</Kicker>
          <Big size={40}>{signed(lucky.luck)}</Big>
          <span className="font-semibold">{`${nameOf(data, lucky.t.team_id)} · ${record(lucky.t.luck.record)}`}</span>
          <Body small>{`${lucky.t.ranks.points_for ? `${ordinal(lucky.t.ranks.points_for)} in scoring. ` : ""}The points earned ${lucky.earned.toFixed(1)} wins.`}</Body>
        </EliteCard>
        <EliteCard className="flex flex-col gap-1 p-5">
          <Kicker>Unluckiest</Kicker>
          <Big size={40}>{signed(unlucky.luck)}</Big>
          <span className="font-semibold">{`${nameOf(data, unlucky.t.team_id)} · ${record(unlucky.t.luck.record)}`}</span>
          <Body small>{`${unlucky.t.ranks.all_play ? `${ordinal(unlucky.t.ranks.all_play)} vs everyone. ` : ""}The points earned ${unlucky.earned.toFixed(1)} wins.`}</Body>
        </EliteCard>
        {clutch && (
          <EliteCard className="flex flex-col gap-1 p-5">
            <Kicker>Close games · under 10</Kicker>
            <Big size={40}>{`${clutch.close_games.wins}–${clutch.close_games.losses}`}</Big>
            <span className="font-semibold">{nameOf(data, clutch.team_id)}</span>
            <Body small>The best record in games decided by under 10 points.</Body>
          </EliteCard>
        )}
      </div>

      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <Section title="Real vs earned" aside="wins">
          <Body small>Play every team every week and see how often the score wins. That rate times the games played is the record the points earned.</Body>
          <div className="flex gap-4 text-[12px]">
            <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-white" />Real record</span>
            <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full border-2" style={{ borderColor: ELITE.soft }} />Earned</span>
          </div>
          {rows.map((r) => {
            const lo = Math.min(r.wins, r.earned);
            const hi = Math.max(r.wins, r.earned);
            return (
              <div key={r.t.team_id} className="flex min-h-8 items-center gap-3">
                <span className="w-20 truncate text-[13px] font-semibold" style={mineStyle(r.t.team_id)}>{nameOf(data, r.t.team_id)}</span>
                <div className="relative h-4 min-w-0 flex-1" aria-hidden>
                  <div className="absolute top-[7px] right-0 left-0 h-0.5" style={{ background: "rgba(255,255,255,.06)" }} />
                  <div className="absolute top-1.5 h-1 rounded" style={{ left: pct(lo), width: pct(hi - lo), background: r.wins >= r.earned ? GREEN : "rgba(255,255,255,.35)" }} />
                  <div className="absolute top-0.5 -ml-1.5 h-3 w-3 rounded-full border-2" style={{ left: pct(r.earned), borderColor: ELITE.soft, background: ELITE.deep }} />
                  <div className="absolute top-0.5 -ml-1.5 h-3 w-3 rounded-full bg-white" style={{ left: pct(r.wins) }} />
                </div>
                <Mono lit={r.luck >= 1} className="w-12 text-right">{signed(r.luck)}</Mono>
              </div>
            );
          })}
        </Section>

        {order.length > 0 && (
          <Section title="Schedule swap" aside="wins">
            <Body small>Row: the team’s scores. Column: whose schedule. Ringed: the real record. Green: a schedule that would have won more.</Body>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] border-separate border-spacing-[3px]">
                <thead>
                  <tr>
                    <th />
                    {order.map((c) => (
                      <th key={c.team_id} className="min-w-8 font-mono text-[10px] font-semibold" style={{ color: ELITE.soft }}>{nameOf(data, c.team_id).slice(0, 6)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {order.map((r) => {
                    const own = r.schedule!.own.wins;
                    return (
                      <tr key={r.team_id}>
                        <td className="pr-2 text-[12px] font-semibold whitespace-nowrap" style={mineStyle(r.team_id)}>{nameOf(data, r.team_id)}</td>
                        {order.map((c) => {
                          const w = winsWith(r, c.team_id);
                          const self = c.team_id === r.team_id;
                          const style = self
                            ? { background: ELITE.deep, color: "#fff", fontWeight: 700, boxShadow: "inset 0 0 0 2px #fff" }
                            : w > own
                              ? { background: `rgba(57,255,20,${Math.min(0.5, 0.12 + 0.08 * (w - own)).toFixed(2)})`, color: "#fff" }
                              : w < own
                                ? { background: "rgba(255,255,255,.04)", color: ELITE.soft }
                                : { background: "rgba(255,255,255,.1)", color: "#fff" };
                          return (
                            <td key={c.team_id} className="h-8 min-w-8 rounded-md text-center font-mono text-[12px]" style={style}>{w}</td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Section>
        )}
      </div>
    </div>
  );
}

const GOOD = new Set(["Lineup Genius", "Horseshoe", "Trust the Gut", "Waiver Hawk", "Draft King", "Steal of the Draft", "Trade Shark", "Steady Eddie"]);

/** The season's awards from the numbers. */
// Since the 2026-12-09 hub cleanup these sit on the Trophy Wall
// (/seasons/[season]/awards) under the season's own awards, as in the
// app; `bare` swaps the big title for a "From the numbers" kicker.
export function AwardsView({ data, myTeamId, bare = false }: { data: SeasonAnalytics; myTeamId: number | null; bare?: boolean }) {
  const [hero, ...rest] = data.highlights;
  if (!hero) return <Body>No awards yet: they start after the first finished week.</Body>;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {bare ? (
        <div className="flex flex-col gap-1.5 pt-2">
          <Kicker lit>{`From the numbers · ${data.season_complete ? "final" : "so far"}`}</Kicker>
          <Body small>{`Stat awards from Season Analytics${data.season_complete ? "" : ". They lock in after the regular season"}.`}</Body>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-2 text-center">
          <Kicker lit>{data.season_complete ? "Final · regular season" : "So far · locks in after the regular season"}</Kicker>
          <h2 className={`${ANTON} text-5xl leading-none uppercase sm:text-6xl`}>{`The ${data.season} Awards`}</h2>
          <Body small>Every award comes straight from the numbers.</Body>
        </div>
      )}
      <EliteCard tone="green" className="flex flex-col gap-1 p-6">
        <Kicker lit>{hero.title}</Kicker>
        <span className={`${ANTON} text-5xl`} style={{ color: hero.team_id === myTeamId ? GREEN : ELITE.cream }}>{nameOf(data, hero.team_id)}</span>
        <Body small>{hero.team_name}</Body>
        <Body>{hero.line}</Body>
      </EliteCard>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
        {rest.map((h) => {
          const good = GOOD.has(h.title);
          return (
            <EliteCard key={h.title} className="flex flex-col gap-1.5 p-4" style={good ? { border: "1px solid rgba(57,255,20,.3)" } : undefined}>
              <Kicker lit={good}>{h.title}</Kicker>
              <span className={`${ANTON} truncate text-3xl`} style={{ color: h.team_id === myTeamId ? GREEN : ELITE.cream }}>{nameOf(data, h.team_id)}</span>
              <Body small>{h.line}</Body>
            </EliteCard>
          );
        })}
      </div>
    </div>
  );
}
