import { useState, useEffect } from "react";

const DEV_MODE_KEY = "morning_briefing_dev_mode";

// Dev mode is a local-only convenience. It must never bypass auth in a
// production build, so every entry point is gated on Vite's DEV flag.
const DEV_BUILD = import.meta.env.DEV;

export const isDevBuild = (): boolean => DEV_BUILD;

export const isDevModeEnabled = (): boolean => {
  if (!DEV_BUILD) return false;
  try {
    return localStorage.getItem(DEV_MODE_KEY) === "true";
  } catch {
    return false;
  }
};

export const setDevModeEnabled = (enabled: boolean) => {
  if (!DEV_BUILD) return;
  try {
    localStorage.setItem(DEV_MODE_KEY, String(enabled));
  } catch {
    // localStorage unavailable (private mode); dev mode is best-effort only.
  }
  // Dispatch custom event for immediate same-tab sync
  window.dispatchEvent(new Event("storage_dev_mode"));
  // Also dispatch standard storage event for cross-tab (though not strictly needed same-tab)
  window.dispatchEvent(new StorageEvent("storage", {
    key: DEV_MODE_KEY,
    newValue: String(enabled)
  }));
};

export const useDevMode = () => {
  const [enabled, setEnabled] = useState(isDevModeEnabled());

  useEffect(() => {
    if (!DEV_BUILD) return;
    const handleSync = () => {
      setEnabled(isDevModeEnabled());
    };

    window.addEventListener("storage_dev_mode", handleSync);
    window.addEventListener("storage", handleSync);

    return () => {
      window.removeEventListener("storage_dev_mode", handleSync);
      window.removeEventListener("storage", handleSync);
    };
  }, []);

  return {
    isDevMode: DEV_BUILD && enabled,
    toggleDevMode: () => setDevModeEnabled(!enabled)
  };
};
