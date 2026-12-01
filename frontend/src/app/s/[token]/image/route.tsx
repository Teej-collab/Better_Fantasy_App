import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import { LINK_FONT, LinkCard } from "@/components/share/LinkCard";
import { fullMatchupHeight, fullStandingsHeight, ShareImage, type ShareAssets } from "@/components/share/ShareImage";
import { FORMAT_SIZE, getShareCard, type ShareFormat } from "@/lib/share";

// A shared card as a PNG (2026-11-10): /s/{token}/image?f=post|story|wide.
// Public like the link itself. Built live, so a shared live matchup
// keeps moving; cached a minute at the edge.

const DIR = path.join(process.cwd(), "public/share-fonts");
// A minute fresh; after that the last picture goes out at once while the
// next one draws (2026-12-01: Full takes ~10 seconds to draw, and the
// app's preview gave up waiting).
const CACHE = "public, max-age=60, s-maxage=60, stale-while-revalidate=600";
let fonts: Promise<{ name: string; data: Buffer; weight: 400 | 500 | 700; style: "normal" }[]> | null = null;
let emblem: Promise<string> | null = null;

function loadFonts() {
  fonts ??= Promise.all([
    readFile(path.join(DIR, "Anton-Regular.ttf")).then((data) => ({ name: "Anton", data, weight: 400 as const, style: "normal" as const })),
    readFile(path.join(DIR, "Satisfy-Regular.ttf")).then((data) => ({ name: "Satisfy", data, weight: 400 as const, style: "normal" as const })),
    readFile(path.join(DIR, "Inter-Medium.ttf")).then((data) => ({ name: "Inter", data, weight: 500 as const, style: "normal" as const })),
    readFile(path.join(DIR, "Inter-Bold.ttf")).then((data) => ({ name: "Inter", data, weight: 700 as const, style: "normal" as const })),
  ]);
  return fonts;
}

// The link preview's scoreboard type (components/share/LinkCard.tsx).
let linkFont: Promise<Buffer> | null = null;
function loadLinkFont() {
  linkFont ??= readFile(path.join(process.cwd(), "public/fonts/BigShoulders_900Black.ttf"));
  return linkFont;
}

function loadEmblem() {
  emblem ??= readFile(path.join(DIR, "emblem.png")).then((b) => `data:image/png;base64,${b.toString("base64")}`);
  return emblem;
}

// A missing headshot shouldn't sink the card, so each is fetched here and
// left out if it fails.
async function inline(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    // Sleeper serves PNGs labeled image/jpeg, which the renderer rejects,
    // so go by the file's own first bytes. Anything else (WebP) is left out.
    const type = bytes[0] === 0x89 && bytes[1] === 0x50 ? "image/png" : bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : null;
    return type ? `data:${type};base64,${bytes.toString("base64")}` : null;
  } catch {
    return null;
  }
}

// Every player photo and team logo anywhere on the card (stars, bet legs,
// trade sides, the bracket…).
function headshotsIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(headshotsIn);
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => ((k === "headshot" || k === "logo") && typeof v === "string" ? [v] : headshotsIn(v)));
  }
  return [];
}

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const f = new URL(request.url).searchParams.get("f");
  const fmt: ShareFormat = f === "story" || f === "wide" || f === "full" ? f : "post";
  const found = await getShareCard(token);
  if (!found) return new Response("Not found", { status: 404 });
  // A scenario guide's link draws any one of its path cards too (?p=2),
  // so "All cards" and the swipeable page need only the one link.
  const p = Number(new URL(request.url).searchParams.get("p"));
  const data =
    found.kind === "path" && Number.isInteger(p) && p >= 1 && p <= (found.card.win?.paths.length ?? 0)
      ? { ...found, card: { ...found.card, path: p } }
      : found;

  const headshotUrls = [...new Set(headshotsIn(data.card))];
  const [fontData, emblemSrc, shots] = await Promise.all([loadFonts(), loadEmblem(), Promise.all(headshotUrls.map(inline))]);
  const host = new URL(request.url).host.replace(/^www\./, "");
  const assets: ShareAssets = { emblem: emblemSrc, headshots: Object.fromEntries(headshotUrls.map((u, i) => [u, shots[i]])), address: `${host}/s/${token}` };

  // The link preview (what Messages and the like show) is the invite-
  // card style for every kind (2026-11-17); post and story keep theirs.
  if (fmt === "wide") {
    const big = await loadLinkFont();
    return new ImageResponse(<LinkCard data={data} photos={assets.headshots} />, {
      ...FORMAT_SIZE.wide,
      fonts: [...fontData, { name: LINK_FONT, data: big, weight: 400 as const, style: "normal" as const }],
      headers: { "Cache-Control": CACHE },
    });
  }

  // The full head-to-head is as tall as its rosters, the full standings as
  // its teams and their scenarios; anything else asked for "full" gets the post.
  const shape = fmt === "full" && data.kind !== "matchup" && data.kind !== "standings" ? "post" : fmt;
  const size =
    shape !== "full"
      ? FORMAT_SIZE[shape]
      : { width: FORMAT_SIZE.full.width, height: data.kind === "matchup" ? fullMatchupHeight(data.card) : data.kind === "standings" ? fullStandingsHeight(data.card) : FORMAT_SIZE.full.height };
  return new ImageResponse(<ShareImage data={data} fmt={shape} assets={assets} />, {
    ...size,
    fonts: fontData,
    headers: { "Cache-Control": CACHE },
  });
}
