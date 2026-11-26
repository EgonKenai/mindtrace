import "server-only";

// Instance-wide budget: cookie removal and spoofed forwarding headers cannot reset it.
export function createDemoRateLimiter(now = Date.now) {
  let startedAt = now();
  let used = 0;
  let active = 0;
  return {
    acquire(): (() => void) | null {
      if (now() - startedAt >= 10 * 60 * 1000) {
        startedAt = now();
        used = 0;
      }
      if (used >= 20 || active >= 2) return null;
      used += 1;
      active += 1;
      let released = false;
      return () => {
        if (!released) active -= 1;
        released = true;
      };
    },
  };
}

export const demoRateLimiter = createDemoRateLimiter();
