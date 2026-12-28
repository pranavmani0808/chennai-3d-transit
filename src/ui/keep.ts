const testing = new URLSearchParams(location.search).has("shot");

/** What this person's device settled on last time. Private windows may refuse to keep it. */
export const keep = {
  get: (k: string) => { try { return testing ? null : localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { if (!testing) localStorage.setItem(k, v); } catch { /* It is only a shortcut. */ } },
};
