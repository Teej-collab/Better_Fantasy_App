"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { reviewChugRecord, type ChugFeedEntry } from "@/lib/api";
import { ELITE } from "@/components/elite/Elite";

/**
 * A chug whose camera time beat the league record waits for the
 * commissioner (backend app/domain/chug_record.py): everyone sees it's
 * under review; the commissioner can Confirm the time or Fix it with the
 * real seconds off the video. Fix time also stays on every other chug
 * for the commissioner, for a time the camera got wrong.
 */
export function ChugRecordReview({ chug, canManage }: { chug: ChugFeedEntry; canManage: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [seconds, setSeconds] = useState("");
  const waiting = chug.record_review === "pending";
  if (!waiting && !canManage) return null;

  async function run(value?: number) {
    setPending(true);
    try {
      const res = await reviewChugRecord(chug.id, value);
      setFixing(false);
      router.refresh();
      if (res.record_review === "rejected" && waiting) alert(`${res.seconds}s isn't the league record, so it won't count as one.`);
    } catch {
      alert("That didn't go through — try again.");
    } finally {
      setPending(false);
    }
  }

  const value = Number(seconds);
  const valid = seconds.trim() !== "" && value >= 0.5 && value <= 120;
  const buttonClass =
    "rounded-full border border-amber-500/40 px-2.5 py-1 text-xs font-semibold text-amber-300 transition-colors hover:bg-amber-500/10 disabled:opacity-50";

  return (
    <div className="flex flex-col gap-2">
      {waiting && (
        <p className="text-xs font-semibold" style={{ color: ELITE.orange }}>
          ⏱ {chug.seconds != null ? `${chug.seconds.toFixed(2)}s would be` : "Would be"} a new league record — waiting on the
          commissioner to check the video
        </p>
      )}
      {canManage && (
        <div className="flex flex-wrap items-center gap-2">
          {waiting && (
            <button type="button" disabled={pending} className={buttonClass} onClick={() => run()}>
              Confirm record
            </button>
          )}
          <button type="button" disabled={pending} className={buttonClass} onClick={() => setFixing((f) => !f)} aria-expanded={fixing}>
            Fix time
          </button>
          {fixing && (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (valid) run(value);
              }}
            >
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0.5"
                max="120"
                value={seconds}
                onChange={(e) => setSeconds(e.target.value)}
                placeholder={chug.seconds != null ? chug.seconds.toFixed(2) : "seconds"}
                aria-label="Real chug time in seconds"
                className="w-24 rounded-lg border border-white/15 bg-[#0f141b] px-2 py-1 text-sm"
              />
              <button type="submit" disabled={pending || !valid} className={buttonClass}>
                Save
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
