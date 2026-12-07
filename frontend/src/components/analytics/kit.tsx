import Link from "next/link";
import type { ReactNode } from "react";

import { ANTON, ELITE, EliteCard } from "@/components/elite/Elite";

// Shared pieces for the Season Analytics page (2026-12-07, canvas
// "Season Analytics Mockups"; mirrors mobile/src/components/analytics/
// kit.tsx). Green is the only light; below-average reads as dim white.

export const GREEN = ELITE.green;
export const DIM_BAR = "rgba(255,255,255,0.34)";

export const fmt1 = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}`;
export function ordinal(n: number): string {
  const t = n % 100;
  if (t >= 11 && t <= 13) return `${n}th`;
  return `${n}${({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
}
export const record = (r: { wins: number; losses: number; ties?: number } | null | undefined) =>
  r ? `${r.wins}–${r.losses}${r.ties ? `–${r.ties}` : ""}` : "—";

export const POSITION_WORDS: Record<string, string> = {
  QB: "quarterbacks",
  RB: "running backs",
  WR: "receivers",
  TE: "tight ends",
  K: "kickers",
  DEF: "defenses",
  DL: "linemen",
  LB: "linebackers",
  DB: "defensive backs",
};

// Chart series colors (2026-12-07, "Broadcast"; mirrors mobile kit.tsx).
export const SERIES = { one: GREEN, two: "#22d3ee", three: "#ff5fa2", none: "rgba(255,255,255,0.14)" } as const;
export const FLEX_COLORS: Record<string, string> = { RB: SERIES.one, TE: SERIES.two, WR: SERIES.three, QB: "#ffffff" };

export function Kicker({ children, lit = false }: { children: ReactNode; lit?: boolean }) {
  return (
    <div className="font-mono text-[11px] font-semibold tracking-[0.14em] uppercase" style={{ color: lit ? GREEN : ELITE.soft }}>
      {children}
    </div>
  );
}

export function Big({ children, size = 40, lit = false }: { children: ReactNode; size?: number; lit?: boolean }) {
  return (
    <div
      className={`${ANTON} leading-[1.05]`}
      style={{ fontSize: size, color: lit ? GREEN : ELITE.cream, textShadow: lit ? "0 0 24px rgba(57,255,20,.45)" : undefined }}
    >
      {children}
    </div>
  );
}

export function Body({ children, small = false }: { children: ReactNode; small?: boolean }) {
  return (
    <p className={small ? "text-[13px] leading-snug" : "text-sm leading-relaxed"} style={{ color: small ? ELITE.soft : "rgba(245,244,236,.85)" }}>
      {children}
    </p>
  );
}

export function Mono({ children, dim = false, lit = false, className = "" }: { children: ReactNode; dim?: boolean; lit?: boolean; className?: string }) {
  return (
    <span className={`font-mono text-[13px] ${className}`} style={{ color: lit ? GREEN : dim ? ELITE.soft : ELITE.cream }}>
      {children}
    </span>
  );
}

export function Section({ title, aside, lit = false, children, className = "" }: { title: string; aside?: string; lit?: boolean; children: ReactNode; className?: string }) {
  return (
    <EliteCard tone={lit ? "green" : "plain"} className={`flex min-w-0 flex-col gap-3 p-5 ${className}`}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className={`${ANTON} text-[22px] leading-tight tracking-wide uppercase`}>{title}</h2>
        {aside ? <Kicker>{aside}</Kicker> : null}
      </div>
      {children}
    </EliteCard>
  );
}

export function Sub({ children, lit = false }: { children: ReactNode; lit?: boolean }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1 rounded-[14px] border p-3" style={{ background: "rgba(255,255,255,.04)", borderColor: lit ? "rgba(57,255,20,.4)" : "transparent" }}>
      {children}
    </div>
  );
}

export function Chip({ children, lit = false }: { children: ReactNode; lit?: boolean }) {
  return (
    <span
      className="inline-flex rounded-full px-2.5 py-1 font-mono text-[11px] font-semibold whitespace-nowrap"
      style={{ background: lit ? GREEN : "rgba(255,255,255,.12)", color: lit ? "#06110a" : ELITE.cream }}
    >
      {children}
    </span>
  );
}

/** A bar either side of a center line: right and green above zero, left and dim below. */
export function Diverging({ value, max, height = 10 }: { value: number; max: number; height?: number }) {
  const w = `${(Math.min(Math.abs(value), max) / (max || 1)) * 50}%`;
  return (
    <div className="relative min-w-0 flex-1" style={{ height }} aria-hidden>
      <div className="absolute top-[-4px] bottom-[-4px] left-1/2 w-px" style={{ background: "rgba(255,255,255,.3)" }} />
      <div
        className="absolute top-0 bottom-0 rounded-full"
        style={value >= 0 ? { left: "50%", width: w, background: GREEN } : { right: "50%", width: w, background: DIM_BAR }}
      />
    </div>
  );
}

export function Meter({ pct, lit = true, height = 8 }: { pct: number; lit?: boolean; height?: number }) {
  return (
    <div className="w-full min-w-0 shrink overflow-hidden rounded-full" style={{ height, background: "rgba(255,255,255,.08)" }} aria-hidden>
      <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: lit ? GREEN : "rgba(255,255,255,.55)" }} />
    </div>
  );
}

export function Stacked({ parts, height = 24 }: { parts: { value: number; color: string }[]; height?: number }) {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  return (
    <div className="flex gap-0.5 overflow-hidden rounded-lg" style={{ height }} aria-hidden>
      {parts
        .filter((p) => p.value > 0)
        .map((p, i) => (
          <div key={i} style={{ width: `${(p.value / total) * 100}%`, background: p.color }} />
        ))}
    </div>
  );
}

export function Swatch({ color }: { color: string }) {
  return <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: color }} aria-hidden />;
}

/** A row of name links; the picked one lit. */
export function PickerLinks({ label, items, active }: { label: string; items: { key: string | number; label: string; href: string; dashed?: boolean }[]; active: string | number | null }) {
  return (
    <nav className="flex flex-col gap-2" aria-label={label}>
      <Kicker>{label}</Kicker>
      <div className="flex flex-wrap gap-1.5">
        {items.map((it) => {
          const on = it.key === active;
          return (
            <Link
              key={it.key}
              href={it.href}
              scroll={false}
              aria-current={on ? "page" : undefined}
              className={`flex min-h-10 items-center rounded-full border px-3.5 text-[13px] font-semibold transition-colors ${it.dashed ? "border-dashed" : ""}`}
              style={on ? { background: GREEN, borderColor: GREEN, color: "#06110a" } : { borderColor: "rgba(255,255,255,.16)", color: "rgba(245,244,236,.8)" }}
            >
              {it.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
