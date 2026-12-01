/* eslint-disable @next/next/no-img-element -- Satori draws plain <img>, next/image doesn't exist there */
import type { CSSProperties, ReactNode } from "react";
import type { AwardsCard, BetCard, ChampionCard, ChugCard, InviteCard, LineupRow, MatchupCard, PlayerCard, PowerCard, RecapCard, SeasonAwardsCard, ShareData, ShareFormat, StandingsCard, SurvivorCard, TradeCard, WheelCard, WhatIfCard } from "@/lib/share";
import { ordinal } from "@/lib/bracketEngine";
import { FORMAT_SIZE, whatIfLine } from "@/lib/share";

/**
 * The share cards as images (2026-11-10, the share overhaul): The
 * Weekend's look (neon green, one orange accent, Anton over a Satisfy
 * script, the honeycomb ground) drawn by next/og's ImageResponse in
 * app/s/[token]/image/route.tsx. Satori, not a browser: every box is
 * flex, styles are inline, and shapes are SVG.
 *
 * Post (4:5) and Story (9:16) share one layout, laid out on a 540-wide
 * grid and scaled ×2; Story just has more room. Wide (1.91:1) is the
 * link preview, its own short layout.
 */

const GREEN = "#39ff14";
const ORANGE = "#ff7a1a";
const PEACH = "#ffb27a";
const CREAM = "#f5f4ec";
const BG = "#0b0f14";
const PANEL = "#141a22";
const SOFT = "rgba(245,244,236,0.72)";
const FAINT = "rgba(245,244,236,0.5)";
const LINE = "rgba(255,255,255,0.08)";
const GLOW = "0 0 10px rgba(57,255,20,0.75), 0 0 26px rgba(57,255,20,0.35)";
const ANTON = "Anton";
const SCRIPT = "Satisfy";
const BODY = "Inter";

// `address`: the share link written short on Post and Story pictures, which
// go out without the link itself.
export type ShareAssets = { emblem: string; headshots: Record<string, string | null>; address?: string };

type U = (n: number) => number;

function Row({ style, children }: { style?: CSSProperties; children: ReactNode }) {
  return <div style={{ display: "flex", flexDirection: "row", alignItems: "center", ...style }}>{children}</div>;
}

function Col({ style, children }: { style?: CSSProperties; children: ReactNode }) {
  return <div style={{ display: "flex", flexDirection: "column", ...style }}>{children}</div>;
}

function honeycomb(width: number, height: number, cell: number): string {
  const w = cell;
  const h = cell * 1.75;
  let d = "";
  for (let y = -h; y < height + h; y += h) {
    for (let x = -w; x < width + w; x += w) {
      const cx = x + w / 2;
      d += `M${cx} ${y + 1}L${x + w - 1} ${y + h * 0.163}V${y + h * 0.5}L${cx} ${y + h * 0.663}L${x + 1} ${y + h * 0.5}V${y + h * 0.163}ZM${cx} ${y + h * 0.663}V${y + h}`;
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><path d="${d}" fill="none" stroke="#39ff14" stroke-opacity="0.08" stroke-width="2"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

function Hex({ size, fill, color, children, u }: { size: number; fill: string; color: string; children: ReactNode; u: U }) {
  const w = u(size);
  const h = w * 1.1547;
  return (
    <div style={{ display: "flex", position: "relative", width: w, height: h, alignItems: "center", justifyContent: "center" }}>
      <svg width={w} height={h} viewBox="0 0 100 115.47" style={{ position: "absolute", top: 0, left: 0 }}>
        <polygon points="50,0 100,28.87 100,86.6 50,115.47 0,86.6 0,28.87" fill={fill} />
      </svg>
      <div style={{ display: "flex", fontFamily: ANTON, fontSize: w * 0.5, color, lineHeight: 1 }}>{children}</div>
    </div>
  );
}

function Frame({ fmt, league, right, assets, children }: { fmt: ShareFormat; league: string; right: ReactNode; assets: ShareAssets; children: ReactNode }) {
  const { width, height } = FORMAT_SIZE[fmt];
  const u: U = (n) => (fmt === "wide" ? n * 1.12 : n * 2);
  const pad = fmt === "wide" ? u(28) : u(30);
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width,
        height,
        background: BG,
        color: CREAM,
        fontFamily: BODY,
        position: "relative",
        padding: `${fmt === "story" ? u(70) : pad}px ${u(32)}px ${fmt === "story" ? u(44) : u(24)}px`,
      }}
    >
      <img alt="" src={honeycomb(width, height, u(28))} width={width} height={height} style={{ position: "absolute", top: 0, left: 0 }} />
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width,
          height,
          backgroundImage: "radial-gradient(ellipse at 50% -10%, rgba(57,255,20,0.22), rgba(57,255,20,0) 55%), radial-gradient(circle at 100% 100%, rgba(255,122,26,0.14), rgba(255,122,26,0) 40%)",
        }}
      />
      <div style={{ position: "absolute", top: u(4), left: u(4), width: width - u(8), height: height - u(8), border: `${u(1.5)}px solid rgba(57,255,20,0.4)`, borderRadius: u(18) }} />
      <Row style={{ justifyContent: "space-between" }}>
        <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(13), letterSpacing: u(1), color: SOFT, textTransform: "uppercase" }}>{league}</div>
        {right}
      </Row>
      <Col style={{ flexGrow: 1, justifyContent: fmt === "post" ? "flex-start" : "center", paddingBottom: fmt === "wide" ? u(10) : 0 }}>{children}</Col>
      <Row style={{ justifyContent: "space-between", borderTop: `${u(1)}px solid ${LINE}`, paddingTop: u(12) }}>
        <Row style={{ gap: u(8) }}>
          <img alt="" src={assets.emblem} width={u(34)} height={u(36)} />
          <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(17), letterSpacing: u(0.7), color: GREEN, textShadow: GLOW, textTransform: "uppercase" }}>The Weekend</div>
        </Row>
        <Col style={{ alignItems: "flex-end" }}>
          <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(12), letterSpacing: u(1), color: SOFT, textTransform: "uppercase" }}>Get it for your league</div>
          {fmt !== "wide" && assets.address && <div style={{ display: "flex", fontSize: u(10.5), color: FAINT, marginTop: u(2) }}>{assets.address}</div>}
        </Col>
      </Row>
    </div>
  );
}

const unit = (fmt: ShareFormat): U => (n) => (fmt === "wide" ? n * 1.12 : n * 2);

function Kicker({ u, children }: { u: U; children: ReactNode }) {
  return <div style={{ display: "flex", fontFamily: SCRIPT, fontSize: u(34), color: PEACH, textShadow: "0 0 12px rgba(255,122,26,0.7)", lineHeight: 1.1 }}>{children}</div>;
}

function Title({ u, size = 34, children }: { u: U; size?: number; children: ReactNode }) {
  return <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(size), color: GREEN, textShadow: GLOW, textTransform: "uppercase", letterSpacing: u(0.6), lineHeight: 1.05 }}>{children}</div>;
}

function Label({ u, color = SOFT, children }: { u: U; color?: string; children: ReactNode }) {
  return <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(14), letterSpacing: u(0.8), color, textTransform: "uppercase" }}>{children}</div>;
}

function Panel({ u, tone, style, children }: { u: U; tone?: "glory" | "shame"; style?: CSSProperties; children: ReactNode }) {
  const border = tone === "glory" ? "rgba(57,255,20,0.5)" : tone === "shame" ? "rgba(255,122,26,0.6)" : LINE;
  return (
    <Col style={{ background: PANEL, border: `${u(1.5)}px solid ${border}`, borderRadius: u(16), padding: `${u(12)}px ${u(14)}px`, gap: u(3), ...style }}>
      {children}
    </Col>
  );
}

function Live({ u, children }: { u: U; children: ReactNode }) {
  return (
    <Row style={{ gap: u(6) }}>
      <div style={{ width: u(8), height: u(8), borderRadius: u(4), background: "#ff4d4d" }} />
      <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(13), letterSpacing: u(1), color: "#ff4d4d", textTransform: "uppercase" }}>{children}</div>
    </Row>
  );
}

const fmtScore = (n: number) => n.toFixed(1);

// ---------------------------------------------------------------- matchup
function Matchup({ c, fmt, league, assets }: { c: MatchupCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const lead = c[c.leader];
  const sides = [c.home, c.away];
  const right =
    c.status === "live" ? <Live u={u}>Live · Week {c.week}</Live> : <Label u={u} color={GREEN}>{`Week ${c.week}${c.status === "final" ? " · Final" : ""}`}</Label>;
  const kicker =
    c.status === "final"
      ? c.margin === 0
        ? "Dead even"
        : `${lead.name} wins by ${fmtScore(c.margin)}`
      : c.status === "live"
        ? "Sweating it out"
        : c.rivalry ?? (c.is_playoff ? "Playoffs" : "Game day");
  const scoreSize = fmt === "wide" ? 104 : 92;
  return (
    <Frame fmt={fmt} league={league} right={right} assets={assets}>
      <div style={{ display: "flex", marginTop: u(fmt === "wide" ? 18 : 36) }}>
        <Kicker u={u}>{kicker}</Kicker>
      </div>
      <Row style={{ justifyContent: "space-between", alignItems: "flex-end", marginTop: u(8) }}>
        {sides.map((s, i) => {
          const leading = s === lead && c.margin > 0;
          return (
            <Col key={i} style={{ alignItems: i === 0 ? "flex-start" : "flex-end", maxWidth: "48%" }}>
              <div
                style={{
                  display: "flex",
                  fontFamily: ANTON,
                  fontSize: u(scoreSize),
                  lineHeight: 1,
                  color: leading ? GREEN : "rgba(245,244,236,0.35)",
                  textShadow: leading ? GLOW : "none",
                }}
              >
                {fmtScore(s.score)}
              </div>
              <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(21), textTransform: "uppercase", marginTop: u(8), color: leading ? CREAM : SOFT }}>{s.team_name}</div>
              <div style={{ display: "flex", fontSize: u(13), color: FAINT }}>{[s.name, s.record].filter(Boolean).join(" · ")}</div>
            </Col>
          );
        })}
      </Row>
      {c.status === "live" && c.home.win_probability !== null && (
        <Col style={{ marginTop: u(16), gap: u(6) }}>
          <div style={{ display: "flex", height: u(12), borderRadius: u(7), border: `${u(1)}px solid rgba(57,255,20,0.4)`, background: "#10151c", overflow: "hidden" }}>
            <div style={{ display: "flex", width: `${c.home.win_probability}%`, backgroundImage: `linear-gradient(90deg, ${ORANGE}, ${GREEN})` }} />
          </div>
          <Row style={{ justifyContent: "space-between", fontSize: u(12), color: FAINT }}>
            <div style={{ display: "flex" }}>{`${Math.round(c.home.win_probability)}% to win`}</div>
            <div style={{ display: "flex" }}>{`${c.home.left_to_play} left · ${c.away.left_to_play} left`}</div>
          </Row>
        </Col>
      )}
      {fmt !== "wide" && c.stars.length > 0 && (
        <Col style={{ marginTop: u(26), gap: u(12) }}>
          <Label u={u}>{c.status === "final" ? "Who did it" : "Carrying the load"}</Label>
          {c.stars.map((p) => {
            const img = p.headshot ? assets.headshots[p.headshot] : null;
            return (
              <Row key={p.name} style={{ gap: u(12) }}>
                {img ? (
                  <img alt="" src={img} width={u(48)} height={u(48)} style={{ borderRadius: u(24), border: `${u(2)}px solid rgba(57,255,20,0.55)`, objectFit: "cover" }} />
                ) : (
                  <div style={{ display: "flex", width: u(48), height: u(48), borderRadius: u(24), background: PANEL, border: `${u(2)}px solid rgba(57,255,20,0.55)` }} />
                )}
                <Col style={{ flexGrow: 1 }}>
                  <div style={{ display: "flex", fontWeight: 700, fontSize: u(15) }}>{p.name}</div>
                  <div style={{ display: "flex", fontSize: u(12.5), color: FAINT }}>{p.line ?? `${p.position}${p.pro_team ? ` · ${p.pro_team}` : ""}`}</div>
                </Col>
                <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(26) }}>{fmtScore(p.points)}</div>
              </Row>
            );
          })}
        </Col>
      )}
      {fmt !== "wide" && c.bench_crime && (
        <Panel u={u} tone="shame" style={{ marginTop: u(18) }}>
          <Label u={u} color={ORANGE}>Bench crime</Label>
          <div style={{ display: "flex", fontSize: u(14) }}>{`${c.bench_crime.name} sat ${c.bench_crime.bench_player} for ${c.bench_crime.started_player}: ${fmtScore(c.bench_crime.points)} points left on the bench.`}</div>
        </Panel>
      )}
    </Frame>
  );
}

// ---------------------------------------------------------------- recap
function Recap({ c, fmt, league, assets }: { c: RecapCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const tiles: { tone?: "glory" | "shame"; title: string; who: string; note: string }[] = [];
  if (c.top_score) tiles.push({ tone: "glory", title: "Top score", who: `${c.top_score.name} · ${fmtScore(c.top_score.points)}`, note: "Best of the week" });
  if (c.meltdown) tiles.push({ tone: "shame", title: "Meltdown", who: c.meltdown.name, note: `${fmtScore(c.meltdown.under)} under projection` });
  if (c.bench_crime) tiles.push({ tone: "shame", title: "Bench crime", who: `${c.bench_crime.name} · ${fmtScore(c.bench_crime.points)}`, note: "Left on the bench" });
  if (c.chugs_owed.length) tiles.push({ title: "Chugs owed", who: c.chugs_owed.join(", "), note: "Pay up" });
  return (
    <Frame fmt={fmt} league={league} right={<Label u={u} color={GREEN}>{`Week ${c.week} Recap`}</Label>} assets={assets}>
      <Col style={{ marginTop: u(fmt === "wide" ? 14 : 34) }}>
        <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(60), color: ORANGE, textShadow: "0 0 18px rgba(255,122,26,0.6)", lineHeight: 0.8, height: u(30) }}>“</div>
        <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(fmt === "wide" ? 30 : 31), lineHeight: 1.17, marginTop: u(8) }}>{c.headline}</div>
        {fmt !== "wide" && <div style={{ display: "flex", fontSize: u(13), color: FAINT, marginTop: u(12) }}>The week in one line. Full recap in the app.</div>}
      </Col>
      {fmt !== "wide" && tiles.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: u(10), marginTop: u(24) }}>
          {tiles.map((t) => (
            <Panel key={t.title} u={u} tone={t.tone} style={{ width: u(233) }}>
              <Label u={u} color={t.tone === "glory" ? GREEN : t.tone === "shame" ? ORANGE : SOFT}>{t.title}</Label>
              <div style={{ display: "flex", fontWeight: 700, fontSize: u(15), marginTop: u(3) }}>{t.who}</div>
              <div style={{ display: "flex", fontSize: u(12), color: FAINT }}>{t.note}</div>
            </Panel>
          ))}
        </div>
      )}
    </Frame>
  );
}

// ---------------------------------------------------------------- standings
function Standings({ c, fmt, league, assets }: { c: StandingsCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const cut = c.playoff_teams ?? 0;
  const teams = fmt === "wide" ? c.teams.slice(0, 5) : c.teams;
  const rowH = fmt === "story" ? 48 : teams.length > 10 ? 31 : 35;
  return (
    <Frame fmt={fmt} league={league} right={<Label u={u} color={GREEN}>{c.week ? `Week ${c.week}` : `${c.season}`}</Label>} assets={assets}>
      <div style={{ display: "flex", marginTop: u(fmt === "wide" ? 10 : 20) }}>
        <Title u={u}>The standings</Title>
      </div>
      {cut > 0 && fmt !== "wide" && <div style={{ display: "flex", fontSize: u(13), color: FAINT, marginTop: u(2) }}>{`Top ${cut} make the playoffs.`}</div>}
      <Col style={{ marginTop: u(12) }}>
        <Row style={{ height: u(20), fontFamily: ANTON, fontSize: u(12), color: FAINT, letterSpacing: u(0.6) }}>
          <div style={{ display: "flex", width: u(40) }} />
          <div style={{ display: "flex", flexGrow: 1 }} />
          <div style={{ display: "flex", width: u(60), justifyContent: "flex-end" }}>W-L</div>
          <div style={{ display: "flex", width: u(70), justifyContent: "flex-end" }}>PF</div>
        </Row>
        {teams.map((t) => {
          const inside = cut === 0 || t.seed <= cut;
          return (
            <Col key={t.seed}>
              {cut > 0 && t.seed === cut + 1 && (
                <Row style={{ gap: u(10), margin: `${u(4)}px 0` }}>
                  <div style={{ display: "flex", flexGrow: 1, height: u(2), backgroundImage: `linear-gradient(90deg, ${ORANGE}, rgba(255,122,26,0))` }} />
                  <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(13), color: "#ff9a4a", letterSpacing: u(0.8), textTransform: "uppercase" }}>Playoff line</div>
                </Row>
              )}
              <Row style={{ height: u(rowH) }}>
                <div style={{ display: "flex", width: u(40) }}>
                  <Hex size={24} u={u} fill={inside ? GREEN : "rgba(245,244,236,0.2)"} color={inside ? "#06110a" : CREAM}>
                    {t.seed}
                  </Hex>
                </div>
                <div style={{ display: "flex", flexGrow: 1, fontWeight: 700, fontSize: u(15), color: inside ? CREAM : SOFT }}>{t.name}</div>
                <div style={{ display: "flex", width: u(60), justifyContent: "flex-end", fontFamily: ANTON, fontSize: u(18) }}>{t.record}</div>
                <div style={{ display: "flex", width: u(70), justifyContent: "flex-end", fontFamily: ANTON, fontSize: u(16), color: FAINT }}>{t.points_for.toLocaleString("en-US")}</div>
              </Row>
            </Col>
          );
        })}
      </Col>
    </Frame>
  );
}

// ---------------------------------------------------------------- power rankings
function Power({ c, fmt, league, assets }: { c: PowerCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const [top, ...rest] = c.teams;
  const shown = rest.slice(0, fmt === "wide" ? 3 : fmt === "story" ? 11 : 8);
  return (
    <Frame fmt={fmt} league={league} right={<Label u={u} color={GREEN}>{`Power rankings · Wk ${c.week}`}</Label>} assets={assets}>
      {top && (
        <Row style={{ gap: u(18), marginTop: u(fmt === "wide" ? 14 : 26) }}>
          <Hex size={70} u={u} fill={ORANGE} color="#1a0b00">
            1
          </Hex>
          <Col>
            <Title u={u} size={30}>
              {top.name}
            </Title>
            <div style={{ display: "flex", fontSize: u(13), color: SOFT, marginTop: u(4) }}>{top.team_name}</div>
            {top.why && <div style={{ display: "flex", fontSize: u(12.5), color: FAINT }}>{top.why}</div>}
          </Col>
        </Row>
      )}
      <Col style={{ marginTop: u(18) }}>
        {shown.map((t) => (
          <Row key={t.rank} style={{ height: u(fmt === "story" ? 52 : 44), borderTop: `${u(1)}px solid ${LINE}`, gap: u(12) }}>
            <div style={{ display: "flex", width: u(26), fontFamily: ANTON, fontSize: u(20), color: FAINT }}>{t.rank}</div>
            <Col style={{ flexGrow: 1 }}>
              <div style={{ display: "flex", fontWeight: 700, fontSize: u(15) }}>{t.name}</div>
              {t.why && <div style={{ display: "flex", fontSize: u(11.5), color: FAINT }}>{t.why}</div>}
            </Col>
            <div
              style={{
                display: "flex",
                fontFamily: ANTON,
                fontSize: u(14),
                color: t.movement && t.movement > 0 ? GREEN : t.movement && t.movement < 0 ? ORANGE : FAINT,
              }}
            >
              {t.movement && t.movement > 0 ? `▲ ${t.movement}` : t.movement && t.movement < 0 ? `▼ ${-t.movement}` : "–"}
            </div>
          </Row>
        ))}
      </Col>
    </Frame>
  );
}

// ---------------------------------------------------------------- week awards
function Awards({ c, fmt, league, assets }: { c: AwardsCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const shown = fmt === "wide" ? c.awards.slice(0, 3) : c.awards;
  return (
    <Frame fmt={fmt} league={league} right={<Label u={u} color={GREEN}>{`Week ${c.week} awards`}</Label>} assets={assets}>
      <div style={{ display: "flex", marginTop: u(fmt === "wide" ? 10 : 20) }}>
        <Title u={u}>Glory &amp; shame</Title>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: u(12), marginTop: u(16) }}>
        {shown.map((a) => (
          <Panel key={a.title} u={u} tone={a.tone} style={{ width: fmt === "wide" ? u(320) : u(232), minHeight: u(fmt === "story" ? 150 : 112) }}>
            <Label u={u} color={a.tone === "glory" ? GREEN : ORANGE}>{a.title}</Label>
            <div style={{ display: "flex", fontWeight: 700, fontSize: u(18), marginTop: u(4) }}>{a.name}</div>
            <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(26) }}>{a.value}</div>
            <div style={{ display: "flex", fontSize: u(12), color: FAINT }}>{a.note}</div>
          </Panel>
        ))}
      </div>
    </Frame>
  );
}

function Headshot({ u, src, size }: { u: U; src: string | null | undefined; size: number }) {
  const style = { borderRadius: u(size / 2), border: `${u(2)}px solid rgba(57,255,20,0.55)` };
  return src ? (
    <img alt="" src={src} width={u(size)} height={u(size)} style={{ ...style, objectFit: "cover" }} />
  ) : (
    <div style={{ display: "flex", width: u(size), height: u(size), background: PANEL, ...style }} />
  );
}

function Stat({ u, value, label, hot = false }: { u: U; value: string; label: string; hot?: boolean }) {
  return (
    <Col style={{ flex: 1, alignItems: "center", background: PANEL, border: `${u(1.5)}px solid rgba(57,255,20,0.3)`, borderRadius: u(14), padding: `${u(10)}px 0` }}>
      <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(28), color: hot ? GREEN : CREAM, textShadow: hot ? GLOW : "none", lineHeight: 1 }}>{value}</div>
      <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(12), color: FAINT, letterSpacing: u(0.6), marginTop: u(6), textTransform: "uppercase" }}>{label}</div>
    </Col>
  );
}

// ---------------------------------------------------------------- champion
function Champion({ c, fmt, league, assets }: { c: ChampionCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const wide = fmt === "wide";
  const ord = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;
  return (
    <Frame fmt={fmt} league={league} right={<Label u={u} color={GREEN}>{`${c.season} season`}</Label>} assets={assets}>
      <Col style={{ alignItems: "center", marginTop: u(wide ? 4 : 30) }}>
        {!wide && <img alt="" src={assets.emblem} width={u(150)} height={u(159)} />}
        <div style={{ display: "flex", marginTop: u(wide ? 0 : 14) }}>
          <Kicker u={u}>League champion</Kicker>
        </div>
        <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(wide ? 64 : 58), color: GREEN, textShadow: GLOW, textTransform: "uppercase", lineHeight: 1.05 }}>{c.name}</div>
        <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(18), color: SOFT, textTransform: "uppercase", marginTop: u(4) }}>{c.team_name}</div>
        {c.final && <div style={{ display: "flex", fontSize: u(13), color: FAINT, marginTop: u(4) }}>{c.final}</div>}
      </Col>
      <Row style={{ gap: u(10), marginTop: u(wide ? 16 : 26) }}>
        {c.record && <Stat u={u} value={c.record} label="Record" />}
        {c.points_for !== null && <Stat u={u} value={c.points_for.toLocaleString("en-US")} label="Points" />}
        <Stat u={u} value={ord(c.titles)} label="Title" hot />
      </Row>
    </Frame>
  );
}

// ---------------------------------------------------------------- season awards
function SeasonAwards({ c, fmt, league, assets }: { c: SeasonAwardsCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const shown = fmt === "wide" ? c.awards.slice(0, 3) : fmt === "story" ? c.awards : c.awards.slice(0, 6);
  return (
    <Frame fmt={fmt} league={league} right={<Label u={u} color={GREEN}>{`${c.season} season`}</Label>} assets={assets}>
      <div style={{ display: "flex", marginTop: u(fmt === "wide" ? 10 : 20) }}>
        <Title u={u}>The {c.season} awards</Title>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: u(12), marginTop: u(16) }}>
        {shown.map((a) => (
          <Panel key={a.title} u={u} tone={a.tone} style={{ width: fmt === "wide" ? u(320) : u(232), minHeight: u(fmt === "story" ? 130 : 104) }}>
            <Label u={u} color={a.tone === "glory" ? GREEN : ORANGE}>{a.title}</Label>
            <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(26), marginTop: u(4), textTransform: "uppercase" }}>{a.name}</div>
            {a.note && <div style={{ display: "flex", fontSize: u(12.5), color: FAINT }}>{a.note}</div>}
          </Panel>
        ))}
      </div>
    </Frame>
  );
}

// ---------------------------------------------------------------- chug
function Chug({ c, fmt, league, assets }: { c: ChugCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const wide = fmt === "wide";
  return (
    <Frame fmt={fmt} league={league} right={<Label u={u} color={GREEN}>{c.week ? `Chug board · Week ${c.week}` : "Chug board"}</Label>} assets={assets}>
      <Row style={{ justifyContent: "space-between", alignItems: "flex-end", marginTop: u(wide ? 10 : 30) }}>
        <Col>
          <Kicker u={u}>Chug graded</Kicker>
          <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(46), color: CREAM, textTransform: "uppercase", lineHeight: 1.05 }}>{c.name}</div>
          <div style={{ display: "flex", fontSize: u(13), color: FAINT }}>
            {[c.seconds !== null ? `${c.seconds.toFixed(1)} seconds` : null, c.cheers ? `${c.cheers} cheers` : null].filter(Boolean).join(" · ")}
          </div>
        </Col>
        <Row style={{ alignItems: "flex-end" }}>
          <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(wide ? 110 : 96), lineHeight: 1, color: GREEN, textShadow: GLOW }}>{c.score.toFixed(1)}</div>
          <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(26), color: FAINT, marginBottom: u(10) }}>/10</div>
        </Row>
      </Row>
      {c.line && (
        <Panel u={u} tone="shame" style={{ marginTop: u(wide ? 14 : 22) }}>
          <div style={{ display: "flex", fontSize: u(wide ? 15 : 16), lineHeight: 1.4 }}>{c.line}</div>
        </Panel>
      )}
      {!wide && c.quote && (
        <div style={{ display: "flex", fontFamily: SCRIPT, fontSize: u(26), color: PEACH, marginTop: u(16), textShadow: "0 0 10px rgba(255,122,26,0.5)" }}>{`“${c.quote}”`}</div>
      )}
      {!wide && c.bars.length > 0 && (
        <Col style={{ gap: u(10), marginTop: u(18) }}>
          {c.bars.map((b) => (
            <Row key={b.label} style={{ gap: u(10) }}>
              <div style={{ display: "flex", width: u(120), flexShrink: 0, fontFamily: ANTON, fontSize: u(13), color: SOFT, textTransform: "uppercase", letterSpacing: u(0.6) }}>{b.label}</div>
              <div style={{ display: "flex", width: u(270), flexShrink: 0, height: u(8), borderRadius: u(5), background: "#232831", overflow: "hidden" }}>
                <div style={{ display: "flex", width: u((270 * Math.min(b.value, b.max)) / b.max), backgroundImage: `linear-gradient(90deg, ${ORANGE}, ${GREEN})` }} />
              </div>
              <div style={{ display: "flex", width: u(40), flexShrink: 0, justifyContent: "flex-end", fontFamily: ANTON, fontSize: u(15) }}>{`${b.value}/${b.max}`}</div>
            </Row>
          ))}
        </Col>
      )}
    </Frame>
  );
}

// ---------------------------------------------------------------- bet
const BET_STATUS: Record<string, { label: string; color: string }> = {
  won: { label: "Hit", color: GREEN },
  lost: { label: "Missed", color: ORANGE },
  push: { label: "Push", color: SOFT },
  void: { label: "Void", color: SOFT },
  cashed_out: { label: "Cashed out", color: PEACH },
  open: { label: "Sweating", color: PEACH },
};

function Bet({ c, fmt, league, assets }: { c: BetCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const wide = fmt === "wide";
  const hits = c.legs.filter((l) => l.status === "won").length;
  const odds = c.odds !== null ? (c.odds > 0 ? `+${c.odds}` : `${c.odds}`) : null;
  const money = (n: number) => `$${n % 1 ? n.toFixed(2) : n.toFixed(0)}`;
  const legs = c.legs.slice(0, wide ? 2 : fmt === "story" ? 8 : 5);
  return (
    <Frame fmt={fmt} league={league} right={<Label u={u} color={GREEN}>{c.legs.length > 1 ? `${hits} of ${c.legs.length} hit` : BET_STATUS[c.status]?.label ?? ""}</Label>} assets={assets}>
      <Row style={{ justifyContent: "space-between", alignItems: "flex-end", marginTop: u(wide ? 10 : 28) }}>
        <Col>
          <Kicker u={u}>{`${c.name}'s slip`}</Kicker>
          <Title u={u} size={32}>
            {c.legs.length > 1 ? `${c.legs.length}-leg parlay` : "The bet"}
          </Title>
          {c.stake !== null && c.payout !== null && <div style={{ display: "flex", fontSize: u(13), color: FAINT, marginTop: u(4) }}>{`${money(c.stake)} to win ${money(c.payout)}`}</div>}
        </Col>
        {odds && <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(54), color: c.status === "won" ? GREEN : CREAM, textShadow: c.status === "won" ? GLOW : "none" }}>{odds}</div>}
      </Row>
      <Col style={{ marginTop: u(16) }}>
        {legs.map((l, i) => {
          const st = BET_STATUS[l.status ?? "open"] ?? BET_STATUS.open;
          return (
            <Row key={i} style={{ gap: u(12), padding: `${u(10)}px 0`, borderTop: `${u(1)}px solid ${LINE}` }}>
              <Headshot u={u} src={l.headshot ? assets.headshots[l.headshot] : null} size={40} />
              <div style={{ display: "flex", flexGrow: 1, flexShrink: 1, fontWeight: 700, fontSize: u(14.5) }}>{l.text}</div>
              <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(12), letterSpacing: u(0.8), color: st.color, border: `${u(1)}px solid ${st.color}`, borderRadius: u(12), padding: `${u(4)}px ${u(9)}px`, textTransform: "uppercase" }}>{st.label}</div>
            </Row>
          );
        })}
      </Col>
    </Frame>
  );
}

// ---------------------------------------------------------------- trade
function Trade({ c, fmt, league, assets }: { c: TradeCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const wide = fmt === "wide";
  return (
    <Frame fmt={fmt} league={league} right={<Label u={u} color={GREEN}>{c.date ? `Trade · ${c.date}` : "Trade accepted"}</Label>} assets={assets}>
      <div style={{ display: "flex", marginTop: u(wide ? 8 : 24) }}>
        <Title u={u}>Trade alert</Title>
      </div>
      <Row style={{ gap: u(12), marginTop: u(wide ? 12 : 20), alignItems: "stretch" }}>
        {c.sides.map((side, i) => (
          <Panel key={i} u={u} tone={i === 0 ? "glory" : "shame"} style={{ flex: 1, gap: u(10) }}>
            <Label u={u} color={i === 0 ? GREEN : ORANGE}>{`${side.name} gets`}</Label>
            {side.players.slice(0, wide ? 1 : 3).map((p) => (
              <Row key={p.name} style={{ gap: u(10) }}>
                <Headshot u={u} src={p.headshot ? assets.headshots[p.headshot] : null} size={wide ? 44 : 52} />
                <Col style={{ flexShrink: 1 }}>
                  <div style={{ display: "flex", fontWeight: 700, fontSize: u(15) }}>{p.name}</div>
                  <div style={{ display: "flex", fontSize: u(12), color: FAINT }}>{[p.position, p.pro_team].filter(Boolean).join(" · ")}</div>
                </Col>
              </Row>
            ))}
            {side.picks > 0 && <div style={{ display: "flex", fontSize: u(13), color: SOFT }}>{`+ ${side.picks} draft pick${side.picks > 1 ? "s" : ""}`}</div>}
            {side.players.length === 0 && side.picks === 0 && <div style={{ display: "flex", fontSize: u(13), color: FAINT }}>Nothing back</div>}
          </Panel>
        ))}
      </Row>
    </Frame>
  );
}

// ---------------------------------------------------------------- punishment wheel
function Wheel({ c, fmt, league, assets }: { c: WheelCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const wide = fmt === "wide";
  const size = wide ? 0 : 250;
  const slices = Math.max(c.slices, 6);
  const wedges = Array.from({ length: slices }, (_, i) => {
    const a0 = (i / slices) * 2 * Math.PI - Math.PI / 2 - Math.PI / slices;
    const a1 = a0 + (2 * Math.PI) / slices;
    const p = (a: number) => `${50 + 48 * Math.cos(a)},${50 + 48 * Math.sin(a)}`;
    return <path key={i} d={`M50,50 L${p(a0)} A48,48 0 0,1 ${p(a1)} Z`} fill={i === 0 ? "#2a1a0e" : i % 2 ? "#10151c" : "#1a2a14"} stroke="#39ff14" strokeOpacity="0.5" strokeWidth="0.6" />;
  });
  return (
    <Frame fmt={fmt} league={league} right={<Label u={u} color={GREEN}>{`${c.season} punishment`}</Label>} assets={assets}>
      <Col style={{ alignItems: "center", marginTop: u(wide ? 6 : 26) }}>
        {!wide && (
          <div style={{ display: "flex", position: "relative", width: u(size), height: u(size) }}>
            <svg width={u(size)} height={u(size)} viewBox="0 0 100 100">
              {wedges}
              <circle cx="50" cy="50" r="48" fill="none" stroke="#39ff14" strokeWidth="1.2" />
              <circle cx="50" cy="50" r="13" fill="#0b0f14" stroke="#39ff14" strokeWidth="1" />
              <polygon points="44,0 56,0 50,11" fill={ORANGE} />
            </svg>
          </div>
        )}
        <div style={{ display: "flex", marginTop: u(wide ? 0 : 20) }}>
          <Kicker u={u}>The wheel has spoken</Kicker>
        </div>
        <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(wide ? 44 : 34), textAlign: "center", justifyContent: "center", lineHeight: 1.12, marginTop: u(8), maxWidth: u(460) }}>{c.text}</div>
        {c.loser && <div style={{ display: "flex", fontSize: u(14), color: SOFT, marginTop: u(10) }}>{`${c.loser.name} · last place · ${c.loser.record}`}</div>}
      </Col>
    </Frame>
  );
}

// ---------------------------------------------------------------- what-if
function WhatIf({ c, fmt, league, assets }: { c: WhatIfCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const wide = fmt === "wide";
  return (
    <Frame fmt={fmt} league={league} right={<Label u={u} color={GREEN}>{`${c.season} What-If`}</Label>} assets={assets}>
      <Col style={{ alignItems: "center", marginTop: u(wide ? 6 : fmt === "story" ? 230 : 120) }}>
        <Kicker u={u}>What if…</Kicker>
        <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(wide ? 44 : 40), textAlign: "center", justifyContent: "center", textTransform: "uppercase", lineHeight: 1.1, marginTop: u(8), maxWidth: u(470) }}>{c.team_name}</div>
        <div style={{ display: "flex", fontSize: u(15), color: SOFT, textAlign: "center", justifyContent: "center", marginTop: u(10), maxWidth: u(460) }}>{whatIfLine(c)}</div>
      </Col>
      <Row style={{ gap: u(10), marginTop: u(wide ? 16 : 30), justifyContent: "center" }}>
        <Stat u={u} value={c.record.replace(" proj.", "")} label="Record" />
        <Stat u={u} value={`#${c.seed}`} label="Seed" />
        {c.place !== null && <Stat u={u} value={c.place === 1 ? "Champs" : ordinal(c.place)} label="Finish" hot />}
      </Row>
    </Frame>
  );
}

// ---------------------------------------------------------------- survivor
function Survivor({ c, fmt, league, assets }: { c: SurvivorCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const wide = fmt === "wide";
  return (
    <Frame fmt={fmt} league={league} right={<Label u={u} color={GREEN}>{`${c.season} survivor`}</Label>} assets={assets}>
      <Col style={{ alignItems: "center", marginTop: u(wide ? 6 : fmt === "story" ? 230 : 110) }}>
        <Kicker u={u}>You&apos;re invited</Kicker>
        <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(wide ? 44 : 42), textAlign: "center", justifyContent: "center", textTransform: "uppercase", lineHeight: 1.1, marginTop: u(8), maxWidth: u(470) }}>{c.name}</div>
        <div style={{ display: "flex", fontSize: u(15), color: SOFT, textAlign: "center", justifyContent: "center", marginTop: u(10), maxWidth: u(440) }}>
          Pick one NFL team to win each week. Lose and you&apos;re out, and you can only use each team once.
        </div>
      </Col>
      <Row style={{ gap: u(10), marginTop: u(wide ? 16 : 30), justifyContent: "center" }}>
        <Stat u={u} value={c.join_code} label="Join code" hot />
        <Stat u={u} value={c.entries > 0 ? `${c.alive}/${c.entries}` : "0"} label={c.entries > 0 ? "Alive" : "In so far"} />
        <Stat u={u} value={`Wk ${c.start_week}`} label="Starts" />
      </Row>
    </Frame>
  );
}

// ---------------------------------------------------------------- invite
function Invite({ c, fmt, league, assets }: { c: InviteCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const wide = fmt === "wide";
  const facts = [c.team_count ? `${c.team_count} teams` : `${c.members} members`, c.league_type ? c.league_type.replace(/_/g, " ") : null, c.chug_rule ? "chug rule in effect" : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <Frame fmt={fmt} league={league} right={<Label u={u} color={GREEN}>{"You're invited"}</Label>} assets={assets}>
      <Col style={{ alignItems: "center", marginTop: u(wide ? 2 : 34) }}>
        {!wide && <img alt="" src={assets.emblem} width={u(130)} height={u(138)} />}
        <div style={{ display: "flex", marginTop: u(wide ? 0 : 16) }}>
          <Kicker u={u}>{c.commissioner ? `${c.commissioner} wants you in` : "Come play"}</Kicker>
        </div>
        <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(wide ? 52 : 44), color: GREEN, textShadow: GLOW, textTransform: "uppercase", textAlign: "center", lineHeight: 1.05 }}>{league}</div>
        <div style={{ display: "flex", fontSize: u(14), color: SOFT, marginTop: u(6) }}>{facts}</div>
        {c.seats_left !== null && c.seats_left > 0 && <div style={{ display: "flex", fontSize: u(13), color: PEACH, marginTop: u(4) }}>{`${c.seats_left} seat${c.seats_left > 1 ? "s" : ""} left`}</div>}
        <Panel u={u} tone="glory" style={{ marginTop: u(wide ? 12 : 24), alignItems: "center", padding: `${u(12)}px ${u(26)}px` }}>
          <Label u={u}>Join code</Label>
          <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(40), letterSpacing: u(6), lineHeight: 1.1 }}>{c.invite_code}</div>
        </Panel>
      </Col>
    </Frame>
  );
}

// ---------------------------------------------------------------- Gamecast player
function Player({ c, fmt, league, assets }: { c: PlayerCard; fmt: ShareFormat; league: string; assets: ShareAssets }) {
  const u = unit(fmt);
  const wide = fmt === "wide";
  const live = c.game.status === "in_progress" || c.game.status === "halftime";
  const shot = c.headshot ? assets.headshots[c.headshot] : null;
  const score = c.game.away && c.game.home ? `${c.game.away} ${c.game.away_score ?? 0} @ ${c.game.home} ${c.game.home_score ?? 0}` : null;
  return (
    <Frame
      fmt={fmt}
      league={league}
      right={live ? <Live u={u}>{c.game.clock ?? "Live"}</Live> : <Label u={u} color={GREEN}>{c.game.status === "final" ? "Final" : "Gamecast"}</Label>}
      assets={assets}
    >
      <Row style={{ justifyContent: "space-between", marginTop: u(wide ? 6 : 24) }}>
        <Col style={{ flexShrink: 1 }}>
          <Kicker u={u}>{live ? "He's cooking" : "Stat line"}</Kicker>
          <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(38), textTransform: "uppercase", lineHeight: 1.05, marginTop: u(4) }}>{c.name}</div>
          <div style={{ display: "flex", fontSize: u(13), color: FAINT }}>{[c.position, c.team, score].filter(Boolean).join(" · ")}</div>
          {c.points !== null && (
            <Row style={{ alignItems: "flex-end", marginTop: u(10) }}>
              <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(64), color: GREEN, textShadow: GLOW, lineHeight: 1 }}>{c.points.toFixed(1)}</div>
              <div style={{ display: "flex", fontSize: u(14), color: FAINT, marginLeft: u(8), marginBottom: u(8) }}>pts</div>
            </Row>
          )}
        </Col>
        {shot && <img alt="" src={shot} width={u(wide ? 150 : 170)} height={u(wide ? 150 : 170)} style={{ borderRadius: u(wide ? 75 : 85), border: `${u(3)}px solid rgba(57,255,20,0.6)`, objectFit: "cover" }} />}
      </Row>
      {c.lines.slice(0, wide ? 1 : 3).map((line) => (
        <Col key={line.title} style={{ marginTop: u(wide ? 12 : 18), gap: u(6) }}>
          {!wide && <Label u={u}>{line.title}</Label>}
          <Row style={{ gap: u(8) }}>
            {line.stats.map((st) => (
              <Stat key={st.label} u={u} value={st.value} label={st.label} hot={st.label === "TD" && st.value !== "0"} />
            ))}
          </Row>
        </Col>
      ))}
    </Frame>
  );
}

// ---------------------------------------------------------------- full head-to-head
// The whole matchup as one tall picture (2026-11-29): both lineups slot by
// slot, both benches, and once it's final who shoulda started (SHOULDA on
// the bench, SIT on a starter) and whether the bench would have flipped
// it. Laid out on the 540 grid like Post, every row a fixed height so
// fullMatchupHeight can size the image before it's drawn.
const FULL_ROW = 42;
const SLOT_ORDER = ["QB", "RB", "WR", "TE", "RB/WR/TE", "QB/RB/WR/TE", "D/ST", "K", "DL", "LB", "DB", "IDP"];
const SLOT_SHORT: Record<string, string> = { "RB/WR/TE": "FLX", "QB/RB/WR/TE": "SFLX", "D/ST": "DST", IDP: "IDP" };
const POS_ORDER: Record<string, number> = { QB: 0, RB: 1, WR: 2, TE: 3, K: 4, DEF: 5 };

function fullRows(c: MatchupCard) {
  const starters = (rows: LineupRow[] = []) => [...rows].sort((a, b) => SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot));
  const bench = (rows: LineupRow[] = []) =>
    [...rows].sort((a, b) => (POS_ORDER[a.position] ?? 9) - (POS_ORDER[b.position] ?? 9) || (b.points ?? -99) - (a.points ?? -99));
  const pair = (l: LineupRow[], r: LineupRow[]) => Array.from({ length: Math.max(l.length, r.length) }, (_, i) => ({ l: l[i] ?? null, r: r[i] ?? null }));
  return { starters: pair(starters(c.home.lineup), starters(c.away.lineup)), bench: pair(bench(c.home.bench), bench(c.away.bench)) };
}

export function fullMatchupHeight(c: MatchupCard): number {
  const { starters, bench } = fullRows(c);
  const grid = 30 + 20 + 52 + 118 + 34 + starters.length * FULL_ROW + (bench.length ? 34 + bench.length * FULL_ROW : 0) + (c.shoulda ? 200 : 0) + scenarioPanelHeight(c) + 20 + 100 + 22 + 20;
  return Math.round(grid * 2);
}

// Playoff scenarios (2026-12-01, backend app/domain/playoff_scenarios.py):
// plain-English lines that wrap, so the picture's height counts their
// wrapped lines from a safe characters-per-line estimate (spare room
// just goes to the spacer above the footer).
const SCENARIO_LINE = 17;
const wrapped = (lines: string[], perLine: number) => lines.reduce((h, l) => h + Math.ceil(l.length / perLine) * SCENARIO_LINE + 6, 0);
const SIDE_PER_LINE = 32;

function scenarioPanelHeight(c: MatchupCard): number {
  const sc = c.scenarios;
  if (!sc) return 0;
  return 18 + 30 + 34 + 18 + 12 + 16 + Math.max(wrapped(sc.home, SIDE_PER_LINE), wrapped(sc.away, SIDE_PER_LINE));
}

function scenarioColor(line: string): string {
  if (line.startsWith("Eliminated")) return ORANGE;
  if (line.startsWith("Clinche") || line.startsWith("Locked")) return GREEN;
  return FAINT;
}

function ScenarioLine({ u, line }: { u: U; line: string }) {
  return (
    <Row style={{ alignItems: "flex-start", gap: u(7) }}>
      <div style={{ display: "flex", flexShrink: 0, width: u(7), height: u(7), marginTop: u(5), borderRadius: u(4), background: scenarioColor(line) }} />
      <div style={{ display: "flex", fontSize: u(12.5), lineHeight: 1.36, color: line.startsWith("Nothing") ? FAINT : "rgba(245,244,236,0.88)" }}>{line}</div>
    </Row>
  );
}

function Tag({ u, kind }: { u: U; kind: "shoulda" | "sit" }) {
  return kind === "shoulda" ? (
    <div style={{ display: "flex", flexShrink: 0, fontFamily: ANTON, fontSize: u(9.5), letterSpacing: u(0.8), color: BG, background: ORANGE, borderRadius: u(5), padding: `${u(1)}px ${u(5)}px`, boxShadow: "0 0 10px rgba(255,122,26,0.6)" }}>SHOULDA</div>
  ) : (
    <div style={{ display: "flex", flexShrink: 0, fontFamily: ANTON, fontSize: u(9.5), letterSpacing: u(0.8), color: ORANGE, border: `${u(1)}px dashed rgba(255,122,26,0.7)`, borderRadius: u(5), padding: `0 ${u(5)}px` }}>SIT</div>
  );
}

function FullMatchup({ c, league, assets }: { c: MatchupCard; league: string; assets: ShareAssets }) {
  const u: U = (n) => n * 2;
  const width = FORMAT_SIZE.full.width;
  const height = fullMatchupHeight(c);
  const { starters, bench } = fullRows(c);
  const lead = c[c.leader];
  // Between game windows a half-played week reads as "upcoming": real
  // points still win, projections only before anyone's played.
  const upcoming = c.status === "upcoming" && ![...(c.home.lineup ?? []), ...(c.away.lineup ?? [])].some((p) => p.points !== null);
  const pts = (p: LineupRow | null) => (p ? (upcoming ? p.projected : p.points) : null);
  const kicker =
    c.status === "final" ? (c.margin === 0 ? "Dead even" : `${lead.name} wins by ${fmtScore(c.margin)}`) : c.status === "live" ? "Sweating it out" : c.rivalry ?? (c.is_playoff ? "Playoffs" : "Game day");
  const sideW = u(169);

  const cell = (p: LineupRow | null, o: LineupRow | null, right: boolean, benched: boolean) => {
    const mine = pts(p);
    const theirs = pts(o);
    const ahead = !benched && mine !== null && (theirs === null || mine > theirs);
    const ptsColor = p?.shoulda ? ORANGE : benched ? "rgba(245,244,236,0.35)" : ahead ? CREAM : "rgba(245,244,236,0.45)";
    const sub = !p ? "" : p.points === null && !benched && c.status === "final" ? "Didn’t play" : p.line ?? `${p.position === "DEF" ? "D/ST" : p.position}${p.pro_team ? ` · ${p.pro_team}` : ""}`;
    const tag = p?.shoulda ? <Tag u={u} kind="shoulda" /> : p?.sit ? <Tag u={u} kind="sit" /> : null;
    const name = (
      <div style={{ display: "flex", fontWeight: 700, fontSize: u(13), color: p?.shoulda ? PEACH : benched ? "rgba(245,244,236,0.62)" : CREAM, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: tag ? u(118) : sideW }}>
        {p?.name ?? ""}
      </div>
    );
    const info = (
      <Col style={{ width: sideW, alignItems: right ? "flex-end" : "flex-start" }}>
        <Row style={{ gap: u(6) }}>{right ? [tag, name] : [name, tag]}</Row>
        <div style={{ display: "flex", fontSize: u(10.5), color: FAINT, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: sideW }}>{sub}</div>
      </Col>
    );
    const score = (
      <div style={{ display: "flex", width: u(44), justifyContent: right ? "flex-start" : "flex-end", fontFamily: ANTON, fontSize: u(19), color: ptsColor }}>
        {p ? (mine === null ? "—" : fmtScore(mine)) : ""}
      </div>
    );
    return right ? [score, info] : [info, score];
  };

  const rows = (list: { l: LineupRow | null; r: LineupRow | null }[], benched: boolean) =>
    list.map(({ l, r }, i) => (
      <Row key={i} style={{ height: u(FULL_ROW), gap: u(6), borderBottom: `${u(1)}px solid rgba(255,255,255,0.06)` }}>
        {cell(l, r, false, benched)}
        <div style={{ display: "flex", width: u(38), justifyContent: "center", fontFamily: ANTON, fontSize: u(11), letterSpacing: u(0.6), color: benched ? FAINT : SOFT, border: `${u(1)}px ${benched ? "dashed" : "solid"} rgba(255,255,255,0.12)`, borderRadius: u(6), padding: `${u(3)}px 0` }}>
          {benched ? "BN" : SLOT_SHORT[(l ?? r)!.slot] ?? (l ?? r)!.slot}
        </div>
        {cell(r, l, true, benched)}
      </Row>
    ));

  const section = (label: string, legend?: boolean) => (
    <Row style={{ marginTop: u(16), height: u(18), gap: u(10) }}>
      <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(12), letterSpacing: u(1.4), color: SOFT }}>{label}</div>
      <div style={{ display: "flex", flexGrow: 1, height: u(1), background: "rgba(255,255,255,0.1)" }} />
      {legend && (
        <Row style={{ gap: u(5) }}>
          <Tag u={u} kind="shoulda" />
          <div style={{ display: "flex", fontSize: u(10.5), color: SOFT }}>belonged in the best lineup</div>
        </Row>
      )}
    </Row>
  );

  const s = c.shoulda;
  const loser = s ? c[s.loser] : null;
  const panelLine = !s || !loser ? "" : s.verdict === "one_leg" ? `${loser.name} was one leg short.` : s.verdict === "bench_had_it" ? `${loser.name} had the win sitting on the bench.` : `The bench wouldn’t have saved ${loser.name}.`;
  const surname = (n: string) => n.split(" ").filter((w) => !/^(Jr\.|Sr\.|II|III|IV)$/.test(w)).pop() ?? n;
  const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`);
  const summary = (key: "home" | "away") => {
    const side = c[key];
    if (!s || side.best === undefined) return null;
    const winner = key !== s.loser;
    const verdict = winner ? `Could’ve won by ${fmtScore(s.could_have_won_by)}` : s.verdict === "no" ? `Still loses by ${fmtScore(s.margin)}` : `Wins by ${fmtScore(s.margin)}`;
    const detail = winner
      ? "Won anyway"
      : s.verdict === "one_leg" && s.swap
        ? `Just starting ${surname(s.swap.bench_player)} over ${surname(s.swap.started_player)}`
        : s.sitters.length
          ? `${s.verdict === "no" ? "Even starting" : "Starting"} ${list(s.sitters.slice(0, 3).map(surname))}`
          : "";
    const right = key === "away";
    return (
      <Col style={{ width: u(220), gap: u(2), alignItems: right ? "flex-end" : "flex-start" }}>
        <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(11), letterSpacing: u(1), color: SOFT, textTransform: "uppercase" }}>{`${side.name} · best possible`}</div>
        <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(30), color: CREAM, lineHeight: 1.05 }}>{fmtScore(side.best)}</div>
        <div style={{ display: "flex", fontSize: u(12), color: PEACH }}>{`Left ${fmtScore(side.left_on_bench ?? 0)} on the bench`}</div>
        <div style={{ display: "flex", marginTop: u(4), fontFamily: ANTON, fontSize: u(15), letterSpacing: u(0.4), textTransform: "uppercase", color: !winner && s.verdict !== "no" ? ORANGE : "rgba(245,244,236,0.75)" }}>{verdict}</div>
        <div style={{ display: "flex", fontSize: u(11.5), color: SOFT }}>{detail}</div>
      </Col>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", width, height, background: BG, color: CREAM, fontFamily: BODY, position: "relative", padding: `${u(30)}px ${u(26)}px ${u(22)}px` }}>
      <img alt="" src={honeycomb(width, height, u(28))} width={width} height={height} style={{ position: "absolute", top: 0, left: 0 }} />
      <div style={{ position: "absolute", top: 0, left: 0, width, height, backgroundImage: "radial-gradient(ellipse at 50% -6%, rgba(57,255,20,0.2), rgba(57,255,20,0) 32%), radial-gradient(circle at 100% 100%, rgba(255,122,26,0.14), rgba(255,122,26,0) 30%)" }} />
      <div style={{ position: "absolute", top: u(4), left: u(4), width: width - u(8), height: height - u(8), border: `${u(1.5)}px solid rgba(57,255,20,0.4)`, borderRadius: u(18) }} />
      <Row style={{ justifyContent: "space-between", height: u(20) }}>
        <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(13), letterSpacing: u(1), color: SOFT, textTransform: "uppercase" }}>{league}</div>
        {c.status === "live" ? <Live u={u}>{`Live · Week ${c.week}`}</Live> : <Label u={u} color={GREEN}>{`Week ${c.week}${c.status === "final" ? " · Final" : ""}`}</Label>}
      </Row>
      <div style={{ display: "flex", height: u(52), alignItems: "flex-end" }}>
        <Kicker u={u}>{kicker}</Kicker>
      </div>
      <Row style={{ height: u(118), justifyContent: "space-between", alignItems: "flex-end" }}>
        {[c.home, c.away].map((side, i) => {
          const leading = side === lead && c.margin > 0;
          return (
            <Col key={i} style={{ width: u(236), alignItems: i === 0 ? "flex-start" : "flex-end" }}>
              <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(66), lineHeight: 1, color: leading ? GREEN : "rgba(245,244,236,0.35)", textShadow: leading ? GLOW : "none" }}>{fmtScore(side.score)}</div>
              <div style={{ display: "flex", marginTop: u(6), fontFamily: ANTON, fontSize: u(19), textTransform: "uppercase", color: CREAM, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: u(236) }}>{side.team_name}</div>
              <div style={{ display: "flex", fontSize: u(12), color: FAINT }}>{[side.name, side.record].filter(Boolean).join(" · ")}</div>
            </Col>
          );
        })}
      </Row>
      {section(upcoming ? "STARTERS · PROJECTED" : "STARTERS")}
      <Col>{rows(starters, false)}</Col>
      {bench.length > 0 && section("BENCH", Boolean(s))}
      {bench.length > 0 && <Col>{rows(bench, true)}</Col>}
      {s && (
        <Col style={{ marginTop: u(18), background: PANEL, borderRadius: u(16), padding: `${u(14)}px ${u(16)}px ${u(16)}px`, border: `${u(1.5)}px solid ${s.verdict === "no" ? LINE : "rgba(255,122,26,0.65)"}` }}>
          <div style={{ display: "flex", fontFamily: SCRIPT, fontSize: u(28), lineHeight: 1.1, color: PEACH, textShadow: "0 0 12px rgba(255,122,26,0.6)" }}>Shoulda coulda woulda</div>
          <div style={{ display: "flex", marginTop: u(2), fontSize: u(13), color: "rgba(245,244,236,0.8)" }}>{panelLine}</div>
          <Row style={{ marginTop: u(12), justifyContent: "space-between", alignItems: "flex-start" }}>
            {summary("home")}
            {summary("away")}
          </Row>
        </Col>
      )}
      {c.scenarios && (
        <Col style={{ marginTop: u(18), background: PANEL, borderRadius: u(16), padding: `${u(14)}px ${u(16)}px ${u(16)}px`, border: `${u(1.5)}px solid rgba(57,255,20,0.45)` }}>
          <Row style={{ justifyContent: "space-between", alignItems: "flex-end" }}>
            <div style={{ display: "flex", fontFamily: SCRIPT, fontSize: u(28), lineHeight: 1.1, color: GREEN, textShadow: GLOW }}>Playoff picture</div>
            <Label u={u} color={GREEN}>{`Week ${c.scenarios.week}`}</Label>
          </Row>
          <div style={{ display: "flex", marginTop: u(2), fontSize: u(13), color: "rgba(245,244,236,0.8)" }}>
            {c.scenarios.week > c.week ? `Where they stand going into Week ${c.scenarios.week}` : `What Week ${c.scenarios.week} decides`}
          </div>
          <Row style={{ marginTop: u(12), justifyContent: "space-between", alignItems: "flex-start" }}>
            {(["home", "away"] as const).map((key) => (
              <Col key={key} style={{ width: u(220), gap: u(6) }}>
                <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(11), letterSpacing: u(1), color: SOFT, textTransform: "uppercase" }}>{c[key].name}</div>
                {c.scenarios![key].map((line, i) => (
                  <ScenarioLine key={i} u={u} line={line} />
                ))}
              </Col>
            ))}
          </Row>
        </Col>
      )}
      <FullFooter u={u} assets={assets} />
    </div>
  );
}

function FullFooter({ u, assets }: { u: U; assets: ShareAssets }) {
  return (
    <Col style={{ flexGrow: 1, justifyContent: "flex-end" }}>
      <Row style={{ justifyContent: "space-between", borderTop: `${u(1)}px solid ${LINE}`, paddingTop: u(8) }}>
        <img alt="" src={assets.emblem} width={u(84)} height={u(84)} />
        <Col style={{ alignItems: "flex-end" }}>
          <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(12), letterSpacing: u(1), color: SOFT, textTransform: "uppercase" }}>Get it for your league</div>
          {assets.address && <div style={{ display: "flex", fontSize: u(10.5), color: FAINT, marginTop: u(2) }}>{assets.address}</div>}
        </Col>
      </Row>
    </Col>
  );
}

// ---------------------------------------------------------------- full standings
// The Playoff Picture (2026-12-01): the standings with each team's
// scenarios for the coming week under its row, on the same tall 540 grid
// as the full head-to-head.
const STANDINGS_ROW = 36;
const STANDINGS_PER_LINE = 62;

function standingsLines(t: StandingsCard["teams"][number]): string[] {
  return t.scenarios ?? [];
}

export function fullStandingsHeight(c: StandingsCard): number {
  const cut = c.playoff_teams ?? 0;
  const teams = c.teams.reduce((h, t) => h + STANDINGS_ROW + wrapped(standingsLines(t), STANDINGS_PER_LINE) + 8, 0);
  const grid = 30 + 20 + 52 + 22 + 16 + 20 + teams + (cut > 0 && cut < c.teams.length ? 24 : 0) + 20 + 100 + 22 + 20;
  return Math.round(grid * 2);
}

function FullStandings({ c, league, assets }: { c: StandingsCard; league: string; assets: ShareAssets }) {
  const u: U = (n) => n * 2;
  const width = FORMAT_SIZE.full.width;
  const height = fullStandingsHeight(c);
  const cut = c.playoff_teams ?? 0;
  const sub = [cut > 0 ? `Top ${cut} make the playoffs` : null, c.scenario_week ? `What Week ${c.scenario_week} decides` : null].filter(Boolean).join(" · ");
  return (
    <div style={{ display: "flex", flexDirection: "column", width, height, background: BG, color: CREAM, fontFamily: BODY, position: "relative", padding: `${u(30)}px ${u(26)}px ${u(22)}px` }}>
      <img alt="" src={honeycomb(width, height, u(28))} width={width} height={height} style={{ position: "absolute", top: 0, left: 0 }} />
      <div style={{ position: "absolute", top: 0, left: 0, width, height, backgroundImage: "radial-gradient(ellipse at 50% -6%, rgba(57,255,20,0.2), rgba(57,255,20,0) 32%), radial-gradient(circle at 100% 100%, rgba(255,122,26,0.14), rgba(255,122,26,0) 30%)" }} />
      <div style={{ position: "absolute", top: u(4), left: u(4), width: width - u(8), height: height - u(8), border: `${u(1.5)}px solid rgba(57,255,20,0.4)`, borderRadius: u(18) }} />
      <Row style={{ justifyContent: "space-between", height: u(20) }}>
        <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(13), letterSpacing: u(1), color: SOFT, textTransform: "uppercase" }}>{league}</div>
        <Label u={u} color={GREEN}>{c.week ? `Week ${c.week}` : `${c.season}`}</Label>
      </Row>
      <div style={{ display: "flex", height: u(52), alignItems: "flex-end" }}>
        <Title u={u}>The playoff picture</Title>
      </div>
      <div style={{ display: "flex", height: u(22), fontSize: u(13), color: FAINT }}>{sub}</div>
      <Row style={{ height: u(20), marginTop: u(16), fontFamily: ANTON, fontSize: u(12), color: FAINT, letterSpacing: u(0.6) }}>
        <div style={{ display: "flex", width: u(40) }} />
        <div style={{ display: "flex", flexGrow: 1 }} />
        <div style={{ display: "flex", width: u(60), justifyContent: "flex-end" }}>W-L</div>
        <div style={{ display: "flex", width: u(70), justifyContent: "flex-end" }}>PF</div>
      </Row>
      {c.teams.map((t) => {
        const inside = cut === 0 || t.seed <= cut;
        const lines = standingsLines(t);
        return (
          <Col key={t.seed}>
            {cut > 0 && t.seed === cut + 1 && (
              <Row style={{ gap: u(10), height: u(24) }}>
                <div style={{ display: "flex", flexGrow: 1, height: u(2), backgroundImage: `linear-gradient(90deg, ${ORANGE}, rgba(255,122,26,0))` }} />
                <div style={{ display: "flex", fontFamily: ANTON, fontSize: u(13), color: "#ff9a4a", letterSpacing: u(0.8), textTransform: "uppercase" }}>Playoff line</div>
              </Row>
            )}
            <Row style={{ height: u(STANDINGS_ROW) }}>
              <div style={{ display: "flex", width: u(40) }}>
                <Hex size={24} u={u} fill={inside ? GREEN : "rgba(245,244,236,0.2)"} color={inside ? "#06110a" : CREAM}>
                  {t.seed}
                </Hex>
              </div>
              <div style={{ display: "flex", flexGrow: 1, fontWeight: 700, fontSize: u(15), color: t.status === "eliminated" ? FAINT : inside ? CREAM : SOFT }}>{t.name}</div>
              <div style={{ display: "flex", width: u(60), justifyContent: "flex-end", fontFamily: ANTON, fontSize: u(18) }}>{t.record}</div>
              <div style={{ display: "flex", width: u(70), justifyContent: "flex-end", fontFamily: ANTON, fontSize: u(16), color: FAINT }}>{t.points_for.toLocaleString("en-US")}</div>
            </Row>
            <Col style={{ paddingLeft: u(40), gap: u(6), marginBottom: u(8) }}>
              {lines.map((line, i) => (
                <ScenarioLine key={i} u={u} line={line} />
              ))}
            </Col>
          </Col>
        );
      })}
      <FullFooter u={u} assets={assets} />
    </div>
  );
}

export function ShareImage({ data, fmt, assets }: { data: ShareData; fmt: ShareFormat; assets: ShareAssets }) {
  const league = data.league_name;
  switch (data.kind) {
    case "matchup":
      return fmt === "full" ? <FullMatchup c={data.card} league={league} assets={assets} /> : <Matchup c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "recap":
      return <Recap c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "standings":
      return fmt === "full" ? <FullStandings c={data.card} league={league} assets={assets} /> : <Standings c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "power":
      return <Power c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "awards":
      return <Awards c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "champion":
      return <Champion c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "season_awards":
      return <SeasonAwards c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "chug":
      return <Chug c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "bet":
      return <Bet c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "trade":
      return <Trade c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "wheel":
      return <Wheel c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "invite":
      return <Invite c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "player":
      return <Player c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "whatif":
      return <WhatIf c={data.card} fmt={fmt} league={league} assets={assets} />;
    case "survivor":
      return <Survivor c={data.card} fmt={fmt} league={league} assets={assets} />;
  }
}
