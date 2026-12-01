"use client";

import { useEffect, useState } from "react";
import { ANTON } from "@/components/elite/Elite";
import { createShareLink, FORMAT_SIZE, type ShareFormat, type ShareRef } from "@/lib/share";

// Post and Story send the picture alone; Link sends the link alone, which
// unfurls into the Wide card. Never both: iMessage turned the link into a
// second card under the picture (2026-11-11).
const FORMATS: { key: ShareFormat; label: string; hint: string }[] = [
  { key: "full", label: "Full", hint: "Sends the whole head-to-head as a picture: both lineups, both benches, who shoulda started, and what it means for the playoffs." },
  { key: "post", label: "Post", hint: "Sends the picture, sized for group chats." },
  { key: "story", label: "Story", hint: "Sends the picture, full screen for stories." },
  { key: "wide", label: "Link", hint: "Sends the link. It opens as this card, and anyone can tap through, no sign-in needed." },
];

/**
 * Share a designed card (2026-11-10, the share overhaul): makes the
 * public link (backend app/routers/share.py) and offers the card image
 * (app/s/[token]/image) to the device's own share sheet, a download, the
 * league chat, or a copied link. The web couldn't share images before.
 * The app's twin is mobile/src/components/ShareSheet.tsx.
 */
export function ShareButton({ shareRef, title, label = "Share ↗", className = "" }: { shareRef: ShareRef; title: string; label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`min-h-9 self-end rounded-lg px-2 text-sm font-bold text-[#f5f4ec]/70 hover:text-[#39ff14] ${className}`}
      >
        {label}
      </button>
      {open && <ShareDialog shareRef={shareRef} title={title} onClose={() => setOpen(false)} />}
    </>
  );
}

type Choice = ShareFormat | "all";

// Also opened straight from a screen with its own Share button (What-If).
// `paths`: a scenario guide's path count (Your Path), which adds "All
// cards": the guide and every path card sent together, so they arrive
// as one set to swipe through (2026-12-01).
export function ShareDialog({ shareRef, title, onClose, paths = 0 }: { shareRef: ShareRef; title: string; onClose: () => void; paths?: number }) {
  const [token, setToken] = useState<string | null>(null);
  const formats: { key: Choice; label: string; hint: string }[] = [
    ...(paths > 0 ? [{ key: "all" as const, label: "All cards", hint: `Sends all ${paths + 1} cards at once: the guide and every path, as a set to swipe through.` }] : []),
    ...FORMATS.filter((f) => f.key !== "full" || shareRef.kind === "matchup" || shareRef.kind === "standings").map((f) =>
      f.key === "full" && shareRef.kind === "standings" ? { ...f, hint: "Sends the playoff picture: the standings and what this week decides for every team." } : f,
    ),
  ];
  const [format, setFormat] = useState<Choice>(formats[0].key);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    createShareLink(shareRef).then(
      (t) => live && setToken(t),
      (e) => live && setError(e instanceof Error ? e.message : "Couldn't make a share link."),
    );
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      live = false;
      window.removeEventListener("keydown", onKey);
    };
    // One link per dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A matchup keeps one share link, and Messages saves a link's preview
  // the first time it sees it: a link shared mid-game kept its live
  // score (2026-12-01). Each opening sends an address it hasn't seen.
  // The pictures keep one address each, so the web's cache holds them
  // (a fresh one per opening redrew Full from scratch, 10 seconds).
  const [openedAt] = useState(() => Date.now());
  const link = token ? `${window.location.origin}/s/${token}?v=${openedAt}` : null;
  const imageUrl = token && format !== "all" ? `/s/${token}/image?f=${format}` : null;
  // All cards: the guide, then each path (the image route's p picks one).
  const allUrls = token ? [`/s/${token}/image?f=post`, ...Array.from({ length: paths }, (_, i) => `/s/${token}/image?f=post&p=${i + 1}`)] : [];
  const { width, height } = FORMAT_SIZE[format === "all" ? "post" : format];
  // Fetched ahead, so Share runs straight from the tap: Safari drops a
  // share sheet that waits on a download first.
  const [file, setFile] = useState<{ url: string; file: File } | null>(null);

  useEffect(() => {
    if (!imageUrl) return;
    let live = true;
    fetch(imageUrl)
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => live && blob && setFile({ url: imageUrl, file: new File([blob], `the-weekend-${format}.png`, { type: "image/png" }) }))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [imageUrl, format]);

  // Every format is drawn as soon as the link exists, so the one picked
  // next (Full is the slow one) is ready by then.
  useEffect(() => {
    if (!token) return;
    for (const f of formats) if (f.key !== "all") void fetch(`/s/${token}/image?f=${f.key}`).catch(() => undefined);
    for (const url of allUrls.slice(1)) void fetch(url).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError(null);
    setNote(null);
    try {
      await action();
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setError(e instanceof Error ? e.message : "Something went wrong. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function imageFile(): Promise<File> {
    if (file?.url === imageUrl) return file.file;
    const res = await fetch(imageUrl!);
    if (!res.ok) throw new Error("Couldn't load the card.");
    return new File([await res.blob()], `the-weekend-${format}.png`, { type: "image/png" });
  }

  async function allFiles(): Promise<File[]> {
    return Promise.all(
      allUrls.map(async (url, i) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error("Couldn't load the cards.");
        return new File([await res.blob()], i === 0 ? "the-weekend-scenarios.png" : `the-weekend-path-${i}.png`, { type: "image/png" });
      }),
    );
  }

  // The phone's own share sheet with the image attached where the
  // browser allows it, else just the link.
  async function shareOut() {
    if (format === "all") {
      const files = await allFiles();
      if (navigator.canShare?.({ files })) await navigator.share({ files });
      else await download();
      return;
    }
    if (format === "wide") {
      if (navigator.share) await navigator.share({ url: link! });
      else {
        await navigator.clipboard.writeText(link!);
        setNote("Link copied.");
      }
      return;
    }
    const image = await imageFile();
    if (navigator.canShare?.({ files: [image] })) await navigator.share({ files: [image] });
    else await download();
  }

  async function download() {
    if (format === "all") {
      for (const image of await allFiles()) save(image);
      setNote("Saved.");
      return;
    }
    save(await imageFile());
    setNote("Saved.");
  }

  function save(image: File) {
    const url = URL.createObjectURL(image);
    const a = document.createElement("a");
    a.href = url;
    a.download = image.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const btn = "flex min-h-11 flex-1 items-center justify-center rounded-xl border px-3 text-sm font-bold disabled:opacity-50";

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Share ${title}`}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-t-[22px] border border-[#39ff14]/40 bg-[#0b0f14] p-5 text-[#f5f4ec] shadow-[0_0_34px_rgba(57,255,20,.15)] sm:rounded-[22px]"
      >
        <div className="flex items-center justify-between">
          <h2 className={`${ANTON} text-2xl uppercase tracking-wide text-[#39ff14]`} style={{ textShadow: "0 0 8px rgba(57,255,20,.7)" }}>
            Share
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 bg-[#141a22] hover:bg-white/5">
            <svg viewBox="0 0 24 24" aria-hidden className="h-5 w-5 fill-none stroke-current" strokeWidth={2} strokeLinecap="round">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>

        {format === "all" ? (
          <div className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-1" aria-label="All cards">
            {allUrls.map((url, i) => (
              // eslint-disable-next-line @next/next/no-img-element -- our own image route, already the right size
              <img key={url} src={url} alt={i === 0 ? `${title}: the guide` : `${title}: path ${i}`} width={1080} height={1350} className="h-auto w-[78%] shrink-0 snap-center rounded-[18px] bg-[#141a22]" />
            ))}
            {!token && !error && <span className="text-sm text-[#f5f4ec]/50">Making the cards…</span>}
          </div>
        ) : (
        <div className="mx-auto flex w-full items-center justify-center overflow-hidden rounded-[18px] bg-[#141a22]" style={{ aspectRatio: `${width} / ${height}`, maxHeight: format === "story" || format === "full" ? 440 : undefined, maxWidth: format === "story" ? 248 : format === "full" ? 176 : undefined }}>
          {imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- our own image route, already the right size
            <img src={imageUrl} alt={title} width={width} height={height} className="h-full w-full object-contain" />
          ) : (
            !error && <span className="text-sm text-[#f5f4ec]/50">Making the card…</span>
          )}
        </div>
        )}

        <div role="radiogroup" aria-label="Format" className="grid grid-cols-3 gap-2">
          {formats.map((f) => (
            <button
              key={f.key}
              type="button"
              role="radio"
              aria-checked={format === f.key}
              onClick={() => setFormat(f.key)}
              className={`min-h-10 rounded-xl border text-sm font-bold ${
                format === f.key ? "border-[#39ff14] bg-[#0f1a12] text-[#39ff14]" : "border-white/10 bg-[#10151c] text-[#f5f4ec]/80 hover:border-[#39ff14]/50"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-[#f5f4ec]/55">{formats.find((f) => f.key === format)!.hint}</p>

        {error && <p role="alert" className="text-sm font-semibold text-red-400">{error}</p>}
        {note && <p className="text-sm font-semibold text-[#39ff14]">{note}</p>}

        <div className="flex gap-2">
          <button
            type="button"
            disabled={!link || busy !== null}
            onClick={() =>
              void run("chat", async () => {
                const res = await fetch("/api/backend/chat/league/share", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ body: `${title} ${link}` }),
                });
                if (!res.ok) throw new Error("Couldn't post it to the league chat.");
                setNote("Posted to the league chat.");
              })
            }
            className={`${btn} border-[#39ff14] bg-[#0f1a12] text-[#39ff14]`}
          >
            League chat
          </button>
          <button type="button" disabled={!link || busy !== null} onClick={() => void run("out", shareOut)} className={`${btn} border-white/15 hover:bg-white/5`}>
            Share
          </button>
        </div>
        <div className="flex gap-2">
          <button type="button" disabled={!link || busy !== null} onClick={() => void run("save", download)} className={`${btn} border-white/15 hover:bg-white/5`}>
            Download
          </button>
          <button
            type="button"
            disabled={!link || busy !== null}
            onClick={() =>
              void run("copy", async () => {
                await navigator.clipboard.writeText(link!);
                setNote("Link copied.");
              })
            }
            className={`${btn} border-white/15 hover:bg-white/5`}
          >
            Copy link
          </button>
        </div>
      </div>
    </div>
  );
}
