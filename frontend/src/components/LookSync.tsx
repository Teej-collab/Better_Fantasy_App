"use client";

import { useEffect } from "react";
import { getPreferences } from "@/lib/api";

const LOOKS = ["calm", "cosmic", "midnight", "graphite", "ember", "gridiron", "ownersbox"];

/**
 * Brings the Look you saved anywhere (the app's Settings > Look, or this
 * site's) to this browser (2026-12-09). The page paints from the wl_theme
 * cookie before React loads (layout.tsx's APPEARANCE_SCRIPT), and only
 * picking a Look on the website used to set it, so a Look chosen in the
 * app, Owners Box included, never reached the website. Once per visit,
 * signed in: read the saved Look and, if the cookie disagrees, fix both.
 */
export function LookSync() {
  useEffect(() => {
    let done = false;
    try {
      done = sessionStorage.getItem("wl_look_synced") === "1";
    } catch {}
    if (done) return;
    getPreferences()
      .then((prefs) => {
        try {
          sessionStorage.setItem("wl_look_synced", "1");
        } catch {}
        const look = LOOKS.includes(prefs.theme) ? prefs.theme : "calm";
        if (document.documentElement.getAttribute("data-wl-theme") === look) return;
        document.documentElement.setAttribute("data-wl-theme", look);
        document.cookie = `wl_theme=${look}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
      })
      .catch(() => {}); // signed out, or offline: keep what's showing
  }, []);
  return null;
}
