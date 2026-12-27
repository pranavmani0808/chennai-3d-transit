/**
 * The page as laid out. A pinch can leave Safari magnified, even after a restart: panels then hang off the screen and
 * innerWidth no longer matches the layout. So the page is shrunk back to fit what is really on show.
 */
let size: [number, number] | null = null;
const measure = () => {
  const el = document.querySelector<HTMLElement>("#scene")!;
  return (size ??= [el.clientWidth, el.clientHeight]);
};
/** Kept, because asking the browser makes it lay the page out again. */
export const width = (): number => measure()[0];
export const height = (): number => measure()[1];
// Ahead of every other listener, so they see the new size.
addEventListener("resize", () => (size = null), true);

let [x, y, scale] = [0, 0, 1];

/** Where an event is, in layout pixels. */
export const spot = (e: { clientX: number; clientY: number }) => ({ x: (e.clientX - x) * scale, y: (e.clientY - y) * scale });

/** Where an element is, in layout pixels. */
export function boxOf(el: Element): DOMRect {
  const r = el.getBoundingClientRect();
  return new DOMRect((r.x - x) * scale, (r.y - y) * scale, r.width * scale, r.height * scale);
}

/** Undo any magnification, now and whenever it changes. */
export function keepWhole(changed: () => void): void {
  const v = visualViewport;
  if (!v) return;
  const fit = () => {
    size = null;
    const on = v.scale > 1.001;
    [x, y, scale] = on ? [v.offsetLeft, v.offsetTop, v.scale] : [0, 0, 1];
    document.body.style.transform = on ? `translate(${x}px, ${y}px) scale(${1 / scale})` : "";
    // An open dialog lies above the page, out of its reach.
    const mid = [x + v.width / 2 - width() / 2, y + v.height / 2 - height() / 2];
    document.querySelector<HTMLElement>("#where")!.style.transform = on ? `translate(${mid[0]}px, ${mid[1]}px) scale(${1 / scale})` : "";
    changed();
  };
  v.addEventListener("resize", fit);
  v.addEventListener("scroll", fit);
  fit();
}
