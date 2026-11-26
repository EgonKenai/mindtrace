import { afterEach, describe, expect, it, vi } from "vitest";
import { PostHog, type PostHogConfig } from "posthog-js";
import { startAnalytics } from "@/features/analytics/posthog";
import {
  analyticsVersion,
  allowAnalytics,
  consentKey,
  stopAnalytics,
} from "@/features/analytics/events";

function storage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}
function prepare() {
  vi.stubGlobal("navigator", {
    locks: {
      request: (_name: string, callback: () => Promise<unknown>) => callback(),
    },
  });
  vi.stubGlobal("window", {
    dispatchEvent: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
  localStorage.setItem(consentKey, "granted");
  allowAnalytics();
  vi.spyOn(PostHog.prototype, "init").mockImplementation(function (
    this: PostHog,
  ) {
    return this;
  });
  vi.spyOn(PostHog.prototype, "opt_in_capturing").mockImplementation(() => {});
  vi.spyOn(PostHog.prototype, "opt_out_capturing").mockImplementation(() => {});
  vi.spyOn(PostHog.prototype, "clear_opt_in_out_capturing").mockImplementation(
    () => {},
  );
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe("pending SDK lifecycle", () => {
  it.each(["logout", "unmount", "market/config invalidated"])(
    "cancels delayed import on %s",
    async (reason) => {
      prepare();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let mountedAndEnabled = true;
      const pending = startAnalytics(
        "phc_fictional",
        () => mountedAndEnabled,
        async () => {
          await gate;
          return { PostHog };
        },
      );
      if (reason === "logout") stopAnalytics();
      else mountedAndEnabled = false;
      release();
      expect(await pending).toBeUndefined();
      expect(PostHog.prototype.init).not.toHaveBeenCalled();
      if (reason === "logout")
        expect(localStorage.getItem(consentKey)).toBe("denied");
    },
  );
  it("logout invalidates an old import even if quickly allowed again", async () => {
    prepare();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = analyticsVersion();
    const old = startAnalytics(
      "phc_fictional",
      () => true,
      async () => {
        await gate;
        return { PostHog };
      },
    );
    stopAnalytics();
    expect(analyticsVersion()).toBeGreaterThan(before);
    localStorage.setItem(consentKey, "granted");
    allowAnalytics();
    const latest = await startAnalytics(
      "phc_fictional",
      () => true,
      async () => ({ PostHog }),
    );
    release();
    expect(await old).toBeUndefined();
    expect(latest).toBeDefined();
    expect(PostHog.prototype.init).toHaveBeenCalledTimes(1);
    latest?.stop();
  });
  it("never imports without consent or current market/mount approval", async () => {
    prepare();
    const load = vi.fn(async () => ({ PostHog }));
    localStorage.setItem(consentKey, "denied");
    expect(
      await startAnalytics("phc_fictional", () => true, load),
    ).toBeUndefined();
    localStorage.setItem(consentKey, "granted");
    allowAnalytics();
    expect(
      await startAnalytics("phc_fictional", () => false, load),
    ).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });
  it("remains revoked in memory when browser persistence fails", async () => {
    prepare();
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("storage unavailable");
    });
    stopAnalytics();
    const load = vi.fn(async () => ({ PostHog }));
    expect(
      await startAnalytics("phc_fictional", () => true, load),
    ).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });
  it("drops after logout at final whitelist boundary and aborts pending fetch", async () => {
    prepare();
    let config: Partial<PostHogConfig> = {};
    vi.mocked(PostHog.prototype.init).mockImplementation(function (
      this: PostHog,
      _key,
      options,
    ) {
      config = options ?? {};
      return this;
    });
    const fetcher = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetcher);
    const client = await startAnalytics(
      "phc_fictional",
      () => true,
      async () => ({ PostHog }),
    );
    const callback = config.before_send;
    if (typeof callback !== "function") throw new Error("Missing before_send");
    // Exercise real capture's final callback without constructing SDK default metadata.
    const event = {
      event: "journal_created",
      properties: { distinct_id: "fictional-sensitive" },
      uuid: "fictional",
      timestamp: new Date(),
    };
    callback(event);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const options = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    stopAnalytics();
    client?.stop();
    expect(options[1].signal?.aborted).toBe(true);
    callback(event);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("mindtrace.analytics.id.v1")).toBeNull();
  });
});
