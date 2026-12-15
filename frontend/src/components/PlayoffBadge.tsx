// label: "Semifinal · Week 1 of 2" for a playoff game spanning weeks.
export function PlayoffBadge({ label }: { label?: string | null } = {}) {
  return (
    <span className="inline-flex items-center rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800 dark:bg-violet-400/20 dark:text-violet-300">
      {label ?? "Playoffs"}
    </span>
  );
}
