// Keeps object identity across reloads: an item equal to the one already
// shown is kept as that object, so lists leave its row alone instead of
// rendering it again (a reload after every push or read receipt would
// otherwise rebuild every visible row, cards included).

function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!equal(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const oa = a as Record<string, unknown>;
  const ob = b as Record<string, unknown>;
  const ka = Object.keys(oa);
  const kb = Object.keys(ob);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    const k = ka[i];
    if (!Object.prototype.hasOwnProperty.call(ob, k) || !equal(oa[k], ob[k])) return false;
  }
  return true;
}

/** `next`, with each item that equals the one of the same key in `prev` replaced by that one. */
export function reuse<T>(prev: readonly T[], next: readonly T[], key: (item: T) => string): T[] {
  if (prev.length === 0) return [...next];
  const old = new Map<string, T>();
  for (const item of prev) old.set(key(item), item);
  return next.map((item) => {
    const prevItem = old.get(key(item));
    return prevItem !== undefined && equal(prevItem, item) ? prevItem : item;
  });
}
