import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {RateLimiter, type RateLimiterOpts} from "../../../src/rateLimit/index.js";

/** Private state of RateLimiter, read to check what it retains */
type RateLimiterState = {
  bannedIPs: Map<string, number>;
  rateLimiterIP: {tatPerKey: Map<string, number>};
};

const PRUNE_INTERVAL_MS = 10_000;

describe("RateLimiter", () => {
  const opts: RateLimiterOpts = {
    byIPQuota: {maxTokens: 10, replenishAllEvery: 1000},
    globalQuota: {maxTokens: 1_000_000, replenishAllEvery: 1000},
  };
  const ipAt = (i: number): string => `10.${(i >> 16) & 0xff}.${(i >> 8) & 0xff}.${i & 0xff}`;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function create(overrides: Partial<RateLimiterOpts> = {}): {limiter: RateLimiter; state: RateLimiterState} {
    const limiter = new RateLimiter({...opts, ...overrides}, null);
    return {limiter, state: limiter as unknown as RateLimiterState};
  }

  function exceedQuota(limiter: RateLimiter, ip: string): void {
    for (let i = 0; i < opts.byIPQuota.maxTokens; i++) {
      expect(limiter.allowEncodedPacket(ip)).toBe(true);
    }
    expect(limiter.allowEncodedPacket(ip)).toBe(false);
  }

  /** Same as exceedQuota without the per-call assertions, for large loops */
  function ban(limiter: RateLimiter, ip: string): void {
    for (let i = 0; i <= opts.byIPQuota.maxTokens; i++) {
      limiter.allowEncodedPacket(ip);
    }
  }

  it("drops state for IPs that are no longer limited", () => {
    const {limiter, state} = create();
    for (let i = 0; i < 100; i++) {
      expect(limiter.allowEncodedPacket(ipAt(i))).toBe(true);
    }
    expect(state.rateLimiterIP.tatPerKey.size).toBe(100);

    vi.advanceTimersByTime(PRUNE_INTERVAL_MS - 1);
    expect(limiter.allowEncodedPacket(ipAt(100))).toBe(true);
    expect(state.rateLimiterIP.tatPerKey.size).toBe(101);

    // ipAt(100) sent within the last refill interval and is kept, the first 100 are dropped
    vi.advanceTimersByTime(1);
    expect(limiter.allowEncodedPacket(ipAt(101))).toBe(true);
    expect([...state.rateLimiterIP.tatPerKey.keys()]).toEqual([ipAt(100), ipAt(101)]);
  });

  it("keeps limiting an IP across a prune", () => {
    const {limiter, state} = create();
    expect(limiter.allowEncodedPacket("10.0.0.2")).toBe(true);
    vi.advanceTimersByTime(PRUNE_INTERVAL_MS - 1);
    for (let i = 0; i < opts.byIPQuota.maxTokens; i++) {
      expect(limiter.allowEncodedPacket("10.0.0.1")).toBe(true);
    }

    // This call prunes the idle IP, the busy IP's bucket is still empty and must not be reset
    vi.advanceTimersByTime(1);
    expect(limiter.allowEncodedPacket("10.0.0.1")).toBe(false);
    expect(state.rateLimiterIP.tatPerKey.has("10.0.0.2")).toBe(false);
  });

  it("lifts a ban after the ban duration", () => {
    const {limiter, state} = create({banDurationMs: 60_000});
    exceedQuota(limiter, "10.0.0.1");

    vi.advanceTimersByTime(59_999);
    expect(limiter.allowEncodedPacket("10.0.0.1")).toBe(false);

    vi.advanceTimersByTime(1);
    expect(limiter.allowEncodedPacket("10.0.0.1")).toBe(true);
    expect(state.bannedIPs.size).toBe(0);
  });

  it("bans for one hour by default", () => {
    const {limiter} = create();
    exceedQuota(limiter, "10.0.0.1");

    vi.advanceTimersByTime(60 * 60 * 1000 - 1);
    expect(limiter.allowEncodedPacket("10.0.0.1")).toBe(false);

    vi.advanceTimersByTime(1);
    expect(limiter.allowEncodedPacket("10.0.0.1")).toBe(true);
  });

  it("drops ended bans of IPs that are not seen again", () => {
    const {limiter, state} = create({banDurationMs: 1000});
    for (let i = 0; i < 100; i++) {
      exceedQuota(limiter, ipAt(i));
    }
    expect(state.bannedIPs.size).toBe(100);

    vi.advanceTimersByTime(PRUNE_INTERVAL_MS);
    expect(limiter.allowEncodedPacket(ipAt(100))).toBe(true);
    expect(state.bannedIPs.size).toBe(0);
    expect(state.rateLimiterIP.tatPerKey.size).toBe(1);
  });

  it("keeps at most 10000 bans and drops the oldest first", () => {
    const {limiter, state} = create();
    for (let i = 0; i <= 10_000; i++) {
      ban(limiter, ipAt(i));
    }
    expect(state.bannedIPs.size).toBe(10_000);
    expect(state.bannedIPs.has(ipAt(0))).toBe(false);
    expect(state.bannedIPs.has(ipAt(1))).toBe(true);
    expect(state.bannedIPs.has(ipAt(10_000))).toBe(true);
  });

  it("treats a renewed ban as the newest when dropping bans", () => {
    const {limiter, state} = create({banDurationMs: 1000});
    exceedQuota(limiter, ipAt(0));
    vi.advanceTimersByTime(1000);

    // ipAt(0)'s ban has ended but is still stored, fill the rest of the list
    for (let i = 1; i < 10_000; i++) {
      ban(limiter, ipAt(i));
    }
    expect(state.bannedIPs.size).toBe(10_000);

    exceedQuota(limiter, ipAt(0));
    ban(limiter, ipAt(10_000));
    expect(state.bannedIPs.has(ipAt(0))).toBe(true);
    expect(state.bannedIPs.has(ipAt(1))).toBe(false);
  });

  it("rejects a ban duration that is not a positive number", () => {
    expect(() => create({banDurationMs: 0})).toThrow();
    expect(() => create({banDurationMs: -1})).toThrow();
    expect(() => create({banDurationMs: Number.NaN})).toThrow();
    expect(() => create({banDurationMs: "1000" as unknown as number})).toThrow();
  });
});
