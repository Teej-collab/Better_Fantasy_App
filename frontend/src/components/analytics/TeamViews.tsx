import { ANTON, ELITE, EliteCard } from "@/components/elite/Elite";
import type { SeasonAnalytics, TeamAnalytics } from "@/lib/analyticsTypes";

import { Big, Body, Chip, Diverging, FLEX_COLORS, fmt1, GREEN, Kicker, Meter, Mono, ordinal, POSITION_WORDS, record, Section, signed, Stacked, Sub, Swatch } from "./kit";

const lastName = (n: string) => n.split(" ").slice(-1)[0];
const nameOf = (data: SeasonAnalytics, teamId: number) => {
  const t = data.teams.find((x) => x.team_id === teamId);
  return t?.owner_name ?? t?.team_name ?? "—";
};

/** One team's season (any team): mirrors mobile TeamTab. */
export function TeamView({ data, team, isMe }: { data: SeasonAnalytics; team: TeamAnalytics; isMe: boolean }) {
  const who = isMe ? "Your" : `${team.owner_name ?? team.team_name}’s`;
  const carried = team.positions.find((p) => p.position === team.carried_by) ?? null;
  const weak = team.positions.length ? team.positions.reduce((a, b) => (b.vs_league < a.vs_league ? b : a)) : null;
  const maxPos = Math.max(1, ...team.positions.map((p) => Math.abs(p.vs_league)));
  const L = team.lineup;
  const g = team.gut;
  const flex = team.flex[0] ?? null;
  const top = team.players.top_starters;
  const sch = team.schedule;
  const ap = team.luck.all_play;
  const pf = team.weekly ? team.weekly.average * team.weekly.games : null;
  const games = team.luck.record ? team.luck.record.wins + team.luck.record.losses + team.luck.record.ties : 0;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <Kicker>{`${isMe ? "Your season" : `${team.owner_name ?? "Their"} season`} · weeks ${data.weeks[0]}–${data.weeks.at(-1)}`}</Kicker>
          <h2 className={`${ANTON} text-4xl leading-none uppercase sm:text-6xl`} style={{ color: ELITE.cream }}>
            {team.team_name}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-sm" style={{ color: "rgba(245,244,236,.8)" }}>
            <span>{`${team.owner_name ?? ""} · ${record(team.luck.record)}${pf !== null ? ` · ${fmt1(pf)} pts` : ""}`}</span>
            {team.ranks.points_for ? <Chip lit={team.ranks.points_for <= 3}>{`#${team.ranks.points_for} in points`}</Chip> : null}
          </div>
        </div>
        {team.weekly && (
          <div className="flex gap-6">
            <div><Kicker>Average</Kicker><Big size={32}>{team.weekly.average.toFixed(1)}</Big></div>
            <div><Kicker>Best</Kicker><Big size={32}>{team.weekly.best.toFixed(1)}</Big></div>
            <div><Kicker>Worst</Kicker><Big size={32}>{team.weekly.worst.toFixed(1)}</Big></div>
            <div><Kicker>Swing</Kicker><Big size={32}>{`±${team.weekly.spread.toFixed(1)}`}</Big></div>
          </div>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {carried && (
          <EliteCard tone="green" className="flex min-w-0 flex-col gap-3 p-5">
            <Kicker lit>Carried by</Kicker>
            <div className="flex items-end gap-4">
              <span className={`${ANTON} text-[96px] leading-[.85]`} style={{ color: GREEN, textShadow: "0 0 28px rgba(57,255,20,.45)" }}>
                {carried.position}
              </span>
              <div className="flex flex-col gap-1 pb-2">
                <Big size={38}>{signed(carried.vs_league)}</Big>
                <Body small>{`over the league’s average ${POSITION_WORDS[carried.position] ?? carried.position}`}</Body>
              </div>
            </div>
            <Body>{`${who} ${POSITION_WORDS[carried.position] ?? carried.position} scored ${carried.share?.toFixed(1) ?? "—"}% of the points, ${ordinal(carried.rank)} in the league.`}</Body>
            <div className="flex flex-wrap gap-1.5">
              {top.filter((p) => p.position === carried.position).slice(0, 3).map((p) => (
                <Chip key={p.name}>{`${lastName(p.name)} ${p.points.toFixed(1)}`}</Chip>
              ))}
            </div>
            {weak && weak.vs_league < 0 && (
              <div className="flex items-center justify-between gap-3 border-t border-white/10 pt-3">
                <div>
                  <Kicker>Weak spot</Kicker>
                  <Body>{`${weak.position} · ${signed(weak.vs_league)} vs the league average`}</Body>
                </div>
                <Chip>{`#${weak.rank} of ${data.teams.length}`}</Chip>
              </div>
            )}
          </EliteCard>
        )}

        {L && L.efficiency !== null && (
          <Section title="Lineup IQ" aside={team.ranks.efficiency ? `#${team.ranks.efficiency} of ${data.teams.length}` : undefined}>
            <div className="flex items-baseline gap-3">
              <Big size={60}>{`${L.efficiency.toFixed(1)}%`}</Big>
              <Body small>of the best possible lineup</Body>
            </div>
            <Meter pct={L.efficiency} height={10} />
            <Body>{`Started ${fmt1(L.points)} of a possible ${fmt1(L.best_possible)}. ${L.left_on_bench.toFixed(1)} left on the bench${team.ranks.left_on_bench ? `, ${ordinal(team.ranks.left_on_bench)} fewest in the league` : ""}.`}</Body>
            <Kicker>{L.bench_losses.length ? `${L.bench_losses.length} ${L.bench_losses.length === 1 ? "loss" : "losses"} the bench would have won` : "No loss the bench could have won"}</Kicker>
            {L.bench_losses.map((b) => (
              <div key={b.week} className="flex items-center gap-3 rounded-xl px-3 py-2.5" style={{ background: "rgba(255,255,255,.04)" }}>
                <span className={`${ANTON} w-14 text-lg`}>{`WK ${b.week}`}</span>
                <span className="flex-1 text-[13px]" style={{ color: ELITE.soft }}>{`Lost ${b.score.toFixed(1)}–${b.opp_score.toFixed(1)}`}</span>
                <Mono>{`best ${b.best.toFixed(1)}`}</Mono>
              </div>
            ))}
            {team.dead_starts && (
              <div className="flex items-center gap-3 border-t border-white/10 pt-3">
                <Big size={28}>{team.dead_starts.count}</Big>
                <Body small>
                  {team.dead_starts.count === 0
                    ? "starters who didn’t play. Every slot was live."
                    : `${team.dead_starts.count === 1 ? "starter" : "starters"} who didn’t play${team.dead_starts.points_lost ? `: ${team.dead_starts.points_lost.toFixed(1)} points sat on the bench instead` : ""}.`}
                </Body>
              </div>
            )}
          </Section>
        )}

        <Section title="Luck check">
          <div className="flex gap-2">
            <Sub><Kicker>Real record</Kicker><Big size={34}>{record(team.luck.record)}</Big></Sub>
            <Sub><Kicker>vs everyone</Kicker><Big size={34}>{ap ? `${ap.wins}–${ap.losses}` : "—"}</Big></Sub>
          </div>
          {ap && team.luck.record && (
            <Body>{`Against every team every week: ${ap.pct.toFixed(1)}%${team.ranks.all_play ? `, ${ordinal(team.ranks.all_play)} in the league` : ""}. That’s ${((ap.pct / 100) * games).toFixed(1)} earned wins; the real record is ${signed(team.luck.wins_above_expected ?? 0)} from there.`}</Body>
          )}
          {sch && (
            <div className="flex flex-col gap-2 border-t border-white/10 pt-3">
              <Kicker>Schedule swap</Kicker>
              <div className="flex gap-2">
                <Sub lit><Kicker lit>{`Best · ${nameOf(data, sch.best.team_id)}’s`}</Kicker><Big size={28}>{record(sch.best)}</Big></Sub>
                <Sub><Kicker>{`Worst · ${nameOf(data, sch.worst.team_id)}’s`}</Kicker><Big size={28}>{record(sch.worst)}</Big></Sub>
              </div>
              <Body small>
                {sch.better_schedules === 0
                  ? `No schedule in the league would have won more than ${sch.own.wins}.`
                  : `${sch.better_schedules} other ${sch.better_schedules === 1 ? "schedule" : "schedules"} would have won more than the real ${record(sch.own)}.`}
              </Body>
            </div>
          )}
          <div className="border-t border-white/10 pt-3">
            <Kicker>Close games · under 10</Kicker>
            <Big size={26}>{`${team.close_games.wins}–${team.close_games.losses}`}</Big>
          </div>
        </Section>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {team.positions.length > 0 && (
          <Section title="Points by position" aside="vs league avg · rank">
            {team.positions.map((p) => (
              <div key={p.position} className="flex min-h-10 items-center gap-3">
                <div className="flex w-12 flex-col">
                  <span className={`${ANTON} text-xl leading-none`}>{p.position}</span>
                  <Mono dim className="text-[10px]">{`${p.share?.toFixed(1) ?? "—"}%`}</Mono>
                </div>
                <Diverging value={p.vs_league} max={maxPos} height={12} />
                <Mono lit={p.vs_league >= 0} className="w-16 text-right font-semibold">{signed(p.vs_league)}</Mono>
                <Mono dim className="w-9 text-right text-[11px]">{`#${p.rank}`}</Mono>
              </div>
            ))}
          </Section>
        )}

        {g && (
          <Section title="Gut vs projections" aside="start/sit">
            <div className="flex items-baseline gap-3">
              <Big size={52} lit={g.net > 0}>{signed(g.net)}</Big>
              <Body small>points from overruling the projections</Body>
            </div>
            <Body>{`${g.calls} calls in ${g.weeks} weeks went against the projections: ${g.won} paid off, ${g.lost} didn’t.`}</Body>
            <div className="flex gap-2">
              {g.best && g.best.net > 0 && (
                <Sub lit>
                  <Kicker lit>{`Best call · wk ${g.best.week}`}</Kicker>
                  <Body small>{`${g.best.started.join(", ")} over ${g.best.over.join(", ")}`}</Body>
                  <Big size={22}>{signed(g.best.net)}</Big>
                </Sub>
              )}
              {g.worst && g.worst.net < 0 && (
                <Sub>
                  <Kicker>{`Worst call · wk ${g.worst.week}`}</Kicker>
                  <Body small>{`${g.worst.started.join(", ")} over ${g.worst.over.join(", ")}`}</Body>
                  <Big size={22}>{signed(g.worst.net)}</Big>
                </Sub>
              )}
            </div>
            {team.players.should_have_started && (
              <div className="flex items-center gap-3 border-t border-white/10 pt-3">
                <span className={`${ANTON} flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-white/15 text-xl`}>
                  {team.players.should_have_started.position ?? "—"}
                </span>
                <div>
                  <Kicker>Should have started</Kicker>
                  <div className="text-[17px] font-semibold">{team.players.should_have_started.name}</div>
                  <Body small>{`${team.players.should_have_started.points.toFixed(1)} points on the bench in the ${team.players.should_have_started.weeks} weeks the best lineup needed that player.`}</Body>
                </div>
              </div>
            )}
          </Section>
        )}

        {top.length > 0 && (
          <Section title="Top starters" aside="share of points">
            {flex && flex.starts > 0 && (
              <div className="flex flex-col gap-2">
                <Stacked parts={flex.by_position.map((b) => ({ value: b.starts, color: FLEX_COLORS[b.position] ?? "rgba(255,255,255,.5)" }))} />
                <div className="flex flex-wrap gap-4 text-[13px]" style={{ color: ELITE.soft }}>
                  <span className="font-semibold" style={{ color: ELITE.cream }}>{`FLEX · ${flex.points.toFixed(1)} pts`}</span>
                  {flex.by_position.map((b) => (
                    <span key={b.position} className="flex items-center gap-1.5">
                      <Swatch color={FLEX_COLORS[b.position] ?? "rgba(255,255,255,.5)"} />
                      {`${b.position} × ${b.starts} · ${b.points.toFixed(1)}`}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {top.slice(0, 5).map((p) => (
              <div key={p.name} className="flex min-h-9 items-center gap-3">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="truncate text-[15px] font-medium">
                    {p.name} <Mono dim className="text-[11px]">{p.position ?? ""}</Mono>
                  </span>
                  <Meter pct={((p.share ?? 0) / (top[0].share || 1)) * 100} height={4} />
                </div>
                <Mono className="w-14 text-right">{p.points.toFixed(1)}</Mono>
                <Mono dim className="w-12 text-right">{`${p.share?.toFixed(1) ?? "—"}%`}</Mono>
              </div>
            ))}
          </Section>
        )}

        {(team.nfl_teams || team.touchdowns) && (
          <Section title="Where the points came from">
            {team.nfl_teams && (
              <>
                <Kicker>NFL teams</Kicker>
                {team.nfl_teams.top.map((x) => (
                  <div key={x.team} className="flex items-center gap-3">
                    <span className={`${ANTON} w-12 text-xl`}>{x.team}</span>
                    <Meter pct={((x.share ?? 0) / (team.nfl_teams!.top[0].share || 1)) * 100} lit={false} />
                    <Mono className="w-14 text-right">{`${x.share?.toFixed(1) ?? "—"}%`}</Mono>
                  </div>
                ))}
              </>
            )}
            {team.touchdowns && (
              <div className="flex items-center gap-4 border-t border-white/10 pt-3">
                <Big size={44}>{`${team.touchdowns.share.toFixed(1)}%`}</Big>
                <Body small>{`of the starters’ points came from touchdowns: ${team.touchdowns.touchdowns} of them.`}</Body>
              </div>
            )}
          </Section>
        )}
      </div>
    </div>
  );
}

const SEGMENTS = [
  { key: "draft", label: "Draft", color: GREEN },
  { key: "pickup", label: "Pickups", color: "rgba(255,255,255,0.72)" },
  { key: "trade", label: "Trades", color: "rgba(255,255,255,0.4)" },
  { key: "unrecorded", label: "Unrecorded", color: "rgba(255,255,255,0.14)" },
] as const;

/** How a team was built: mirrors mobile BuildTab. */
export function BuildView({ data, team, isMe }: { data: SeasonAnalytics; team: TeamAnalytics; isMe: boolean }) {
  const who = isMe ? "You" : (team.owner_name ?? team.team_name);
  const { dna, draft: dr, waivers: wv, trades: tr } = team;
  const rounds = dr?.by_round.filter((p) => p.vs_round !== null) ?? [];
  const maxVs = Math.max(1, ...rounds.map((p) => Math.abs(p.vs_round ?? 0)));

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-4">
        {dna ? (
          <EliteCard tone="green" className="flex min-w-0 flex-col gap-3 p-5">
            <Kicker lit>Draft-day DNA</Kicker>
            <div className="flex items-baseline gap-3">
              <Big size={64} lit>{`${dna.share.draft?.toFixed(1) ?? "—"}%`}</Big>
              <Body small>of the starters’ points came from the draft</Body>
            </div>
            <Stacked parts={SEGMENTS.map((s) => ({ value: dna.share[s.key] ?? 0, color: s.color }))} />
            <div className="grid grid-cols-2 gap-2 text-[13px]">
              {SEGMENTS.map((s) => (
                <span key={s.key} className="flex items-center gap-2">
                  <Swatch color={s.color} />
                  {s.label}
                  <Mono dim className="ml-auto">{`${dna.share[s.key]?.toFixed(1) ?? "0.0"}%`}</Mono>
                </span>
              ))}
            </div>
            <div className="flex items-center gap-3 border-t border-white/10 pt-3">
              <Big size={36}>{`${dna.still_rostered}/${dna.drafted}`}</Big>
              <Body small>
                {dna.still_rostered === dna.drafted
                  ? "Every draft pick is still on the roster."
                  : `draft picks still on the roster in week ${dna.last_week ?? ""}. The rest were dropped or traded.`}
              </Body>
            </div>
            {(dna.share.unrecorded ?? 0) > 0 && <Body small>Unrecorded: players with no draft pick, add or trade on file (the league’s move log can start after the season did).</Body>}
          </EliteCard>
        ) : (
          <EliteCard className="flex flex-col gap-2 p-5">
            <Kicker>Draft-day DNA</Kicker>
            <Body>This season’s draft isn’t on file, so there’s no telling which points came from the draft.</Body>
          </EliteCard>
        )}

        {wv && (
          <Section title="Waiver wire" aside={`${wv.adds} adds · ${wv.drops} drops`}>
            <div className="flex gap-2">
              <Sub><Kicker>Adds</Kicker><Big size={28}>{wv.adds}</Big></Sub>
              <Sub><Kicker>Starters</Kicker><Big size={28}>{wv.became_starters}</Big></Sub>
              <Sub><Kicker>Points</Kicker><Big size={28}>{wv.points.toFixed(0)}</Big></Sub>
            </div>
            <Body>
              {wv.adds === 0
                ? "Not a single waiver claim or free agent all season."
                : wv.best
                  ? `Best pickup: ${wv.best.name} (${wv.best.position ?? "—"}), ${wv.best.points.toFixed(1)} points in ${wv.best.starts} starts. ${wv.became_starters} pickups started at least 3 weeks.`
                  : `${wv.became_starters} pickups started at least 3 weeks.`}
            </Body>
            {wv.faab_spent !== null && <Body small>{`$${wv.faab_spent} of FAAB spent${wv.points_per_dollar !== null ? `: ${wv.points_per_dollar.toFixed(2)} points a dollar` : ""}.`}</Body>}
          </Section>
        )}

        {tr && (
          <Section title="Trades" aside={`${tr.trades} ${tr.trades === 1 ? "trade" : "trades"}`}>
            <Body>
              {tr.trades === 0
                ? `${who} didn’t make a trade this season.`
                : tr.net >= 0
                  ? `Came out ahead by ${tr.net.toFixed(1)} points: what came in has outscored what went out.`
                  : `Came out behind by ${Math.abs(tr.net).toFixed(1)} points: what went out has outscored what came in.`}
            </Body>
            {data.trades.length > 0 && <Kicker>Every trade this season · points as a starter since</Kicker>}
            {data.trades.map((t, i) => (
              <div key={i} className="flex gap-2">
                {t.sides.map((s) => (
                  <Sub key={s.team_id} lit={s.net > 0}>
                    <span className="text-sm font-bold" style={{ color: s.team_id === team.team_id ? GREEN : ELITE.cream }}>{`${nameOf(data, s.team_id)} got`}</span>
                    <Body small>{s.got.map((x) => x.name).join(", ")}</Body>
                    <Big size={20}>{`${s.points.toFixed(1)} · ${signed(s.net)}`}</Big>
                  </Sub>
                ))}
              </div>
            ))}
          </Section>
        )}
      </div>

      {dr && (
        <Section title="The draft" aside={dr.rank ? `#${dr.rank} of ${data.teams.length}` : undefined}>
          <div className="flex items-baseline gap-3">
            <Big size={48}>{fmt1(dr.points)}</Big>
            <Body small>points from drafted players</Body>
          </div>
          <Body>{`${dr.hits} of ${dr.picks} picks started at least 3 weeks for ${isMe ? "you" : who}.`}</Body>
          <div className="flex gap-2">
            <Sub lit={!!dr.best}>
              <Kicker lit={!!dr.best}>Best pick</Kicker>
              <span className="font-semibold">{dr.best?.name ?? "None"}</span>
              <Body small>{dr.best ? `Round ${dr.best.round}` : "No pick beat its round"}</Body>
              <Big size={22}>{dr.best ? signed(dr.best.vs_round ?? 0) : "—"}</Big>
            </Sub>
            <Sub>
              <Kicker>Bust</Kicker>
              <span className="font-semibold">{dr.bust?.name ?? "No bust"}</span>
              <Body small>{dr.bust ? `Round ${dr.bust.round}` : "Every early pick beat its round"}</Body>
              <Big size={22}>{dr.bust ? signed(dr.bust.vs_round ?? 0) : "—"}</Big>
            </Sub>
          </div>
          {dr.keepers.map((k) => (
            <div key={k.pick} className="flex items-center gap-3 rounded-xl px-3 py-2.5" style={{ background: "rgba(255,255,255,.04)" }}>
              <Kicker>Kept</Kicker>
              <span className="flex-1 font-semibold">{k.name}</span>
              <Mono>{`${k.points.toFixed(1)} pts`}</Mono>
            </div>
          ))}
          <Kicker>Every pick vs its round’s average</Kicker>
          <div className="flex flex-col">
            {rounds.map((p) => (
              <div key={p.pick} className="flex min-h-8 items-center gap-2 border-t border-white/[0.06]">
                <Mono dim className="w-8 text-[11px]">{`R${p.round}`}</Mono>
                <span className="min-w-0 flex-1 truncate text-[13px]">
                  {p.name} <Mono dim className="text-[10px]">{p.position ?? ""}</Mono>
                </span>
                <Mono className="w-12 text-right">{p.points.toFixed(1)}</Mono>
                <div className="flex w-16 shrink-0 sm:w-28">
                  <Diverging value={p.vs_round ?? 0} max={maxVs} />
                </div>
                <Mono lit={(p.vs_round ?? 0) > 0} dim={(p.vs_round ?? 0) <= 0} className="hidden w-14 text-right text-[12px] sm:inline">{signed(p.vs_round ?? 0)}</Mono>
              </div>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}
