import { redirect } from "next/navigation";

// Scoring is the second tab of Rules & Scoring now (2026-12-09 hub
// cleanup, as in the app); old links land there.
export default function ScoringPage() {
  redirect("/rules?tab=scoring");
}
