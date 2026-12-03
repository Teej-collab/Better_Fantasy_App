import type { Metadata } from "next";
import Link from "next/link";
import { ANTON } from "@/components/elite/Elite";

export const metadata: Metadata = { title: "The Playoff Picture — The Weekend" };

// Where the playoff push lands (2026-12-02, backend app/notifications/
// playoff_push.py): the league's full Playoff Picture, every team and its
// scenarios on one tall picture (the standings share link's Full image,
// drawn live). The app has its own copy (mobile/src/app/playoff-picture.tsx).
export default async function PlayoffPicturePage({ searchParams }: { searchParams: Promise<{ s?: string }> }) {
  const { s } = await searchParams;
  const token = s && /^[A-Za-z0-9_-]{4,40}$/.test(s) ? s : null;
  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-5 px-4 py-6 text-[#f5f4ec]">
      {token ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/s/${token}/image?f=full`} alt="The playoff picture: every team and its scenarios this week" width={1080} height={3500} className="h-auto w-full rounded-[22px] bg-[#12161c] shadow-[0_0_34px_rgba(57,255,20,.15)]" />
      ) : (
        <p className="text-sm text-[#f5f4ec]/70">That playoff picture link is broken. The standings have every team&apos;s scenarios.</p>
      )}
      <div className="flex flex-wrap gap-3">
        <Link href="/standings?view=playoffs&mode=path" className={`${ANTON} flex min-h-12 flex-1 items-center justify-center rounded-xl bg-[#39ff14] px-5 text-lg tracking-wide text-[#0b0f14] uppercase`}>
          Your path
        </Link>
        <Link href="/standings?view=playoffs" className={`${ANTON} flex min-h-12 flex-1 items-center justify-center rounded-xl border border-white/20 px-5 text-lg tracking-wide uppercase`}>
          The bracket
        </Link>
      </div>
    </main>
  );
}
