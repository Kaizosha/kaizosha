// Dependency-free property testing: a seeded generator and a runner that reports the failing seed.
export function random(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min, max) => min + Math.floor(next() * (max - min + 1));
  const pick = (items) => items[int(0, items.length - 1)];
  const string = (alphabet = "abcxyz-_ /?&=#<>\"'%", max = 12) =>
    Array.from({ length: int(0, max) }, () => pick([...alphabet])).join("");
  return { next, int, pick, string, bool: () => next() < 0.5 };
}

/** Run `property(rng, seed)` for `runs` seeds; rethrow the first failure with its seed attached. */
export function forAll(runs, property) {
  for (let seed = 1; seed <= runs; seed++) {
    try {
      property(random(seed), seed);
    } catch (error) {
      error.message = `seed ${seed}: ${error.message}`;
      throw error;
    }
  }
}
