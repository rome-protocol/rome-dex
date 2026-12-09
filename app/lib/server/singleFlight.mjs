// One shared in-flight call per key, and nothing kept afterwards. Callers that arrive while `load()` runs get its answer; a call after
// it has finished (or failed) loads again, so an error is never remembered. No Next.js imports, so node --test pins it.
// /api/price uses it in front of its own short cache: a page-load burst, or the moment that cache expires, sends one upstream read.

/**
 * @template T
 * @returns {(key: string, load: () => Promise<T>) => Promise<T>}
 */
export function createSingleFlight() {
  /** @type {Map<string, Promise<T>>} */
  const loading = new Map();
  return (key, load) => {
    const running = loading.get(key);
    if (running) return running;
    const p = (async () => load())(); // a load that throws at once becomes a rejection like any other
    loading.set(key, p);
    const free = () => { if (loading.get(key) === p) loading.delete(key); };
    p.then(free, free);
    return p;
  };
}
