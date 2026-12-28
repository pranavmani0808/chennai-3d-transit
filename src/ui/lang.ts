import { TAMIL } from "./tamil.ts";

export type Lang = "en" | "ta";

let lang: Lang = "en";
const listeners: (() => void)[] = [];

export const current = (): Lang => lang;
/** Run this now and whenever the language changes. */
export const onLang = (run: () => void): void => void listeners.push(run);

/** What a sentence says in a language, with {names} filled in. English is its own key. */
export const say = (l: Lang, en: string, fill: Record<string, string | number> = {}): string => (l === "ta" ? (TAMIL[en] ?? en) : en).replace(/\{(\w+)\}/g, (_, k: string) => String(fill[k]));
export const tr = (en: string, fill?: Record<string, string | number>): string => say(lang, en, fill);

/** A station's name. A few have no Tamil name in the data. */
export const nameIn = (l: Lang, s: { name: string; nameTa: string | null }): string => (l === "ta" && s.nameTa) || s.name;
export const nameOf = (s: { name: string; nameTa: string | null }): string => nameIn(lang, s);

/** Words written straight into index.html, with their English. */
const fixed: { put: (s: string) => void; en: string }[] = [];

function collect(): void {
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const node = n;
    const en = node.nodeValue!.replace(/\s+/g, " ").trim();
    if (!en || ["SCRIPT", "NOSCRIPT"].includes(node.parentElement!.tagName)) continue;
    const [before, after] = [/^\s/.test(node.nodeValue!) ? " " : "", /\s$/.test(node.nodeValue!) ? " " : ""];
    fixed.push({ en, put: (s) => (node.nodeValue = before + s + after) });
  }
  for (const e of document.querySelectorAll("[aria-label]")) fixed.push({ en: e.getAttribute("aria-label")!, put: (s) => e.setAttribute("aria-label", s) });
}

export function setLang(l: Lang): void {
  if (!fixed.length) collect();
  lang = l;
  document.documentElement.lang = l;
  for (const f of fixed) f.put(tr(f.en));
  for (const run of listeners) run();
}
