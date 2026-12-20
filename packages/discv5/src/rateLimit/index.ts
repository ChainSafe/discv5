import type {IDiscv5Metrics} from "../metrics.js";
import {RateLimiterGRCA, type RateLimiterQuota} from "./rateLimiterGRCA.js";

type IPAddress = string;

/**
 * How often state for IPs that are no longer limited is dropped. Pruning runs on the next packet and walks every
 * per-IP entry, so a shorter interval keeps both the maps and each prune small. The total work stays the same.
 */
const PRUNE_INTERVAL_MS = 10 * 1000;
/** Default time an IP stays banned after exceeding `byIPQuota` */
const DEFAULT_BAN_DURATION_MS = 60 * 60 * 1000;
/** Maximum number of banned IPs kept, the oldest ban is dropped first */
const MAX_BANNED_IPS = 10_000;

export interface PacketSrc {
  address: IPAddress;
  family: "IPv4" | "IPv6";
  port: number;
  size: number;
}

export interface RateLimiterOpts {
  globalQuota: RateLimiterQuota;
  byIPQuota: RateLimiterQuota;
  /** How long an IP stays banned after exceeding `byIPQuota`, in milliseconds. Must be positive, defaults to 1 hour */
  banDurationMs?: number;
}

export interface IRateLimiter {
  allowEncodedPacket(ip: IPAddress): boolean;
  addExpectedResponse(ip: IPAddress): void;
  removeExpectedResponse(ip: IPAddress): void;
}

export class RateLimiter implements IRateLimiter {
  private readonly rateLimiterGlobal: RateLimiterGRCA<null>;
  private readonly rateLimiterIP: RateLimiterGRCA<IPAddress>;
  private readonly banDurationMs: number;

  /** Banned IPs and the time their ban ends, in insertion order */
  private readonly bannedIPs = new Map<IPAddress, number>();
  private readonly expectedResponsesByIP = new Map<IPAddress, number>();
  private lastPruneMs = Date.now();

  constructor(
    opts: RateLimiterOpts,
    private readonly metrics: IDiscv5Metrics | null
  ) {
    this.rateLimiterGlobal = RateLimiterGRCA.fromQuota(opts.globalQuota);
    this.rateLimiterIP = RateLimiterGRCA.fromQuota(opts.byIPQuota);
    this.banDurationMs = opts.banDurationMs ?? DEFAULT_BAN_DURATION_MS;
    if (typeof this.banDurationMs !== "number" || !(this.banDurationMs > 0)) {
      throw Error("Ban duration must be a positive number");
    }
  }

  allowEncodedPacket(ip: IPAddress): boolean {
    const now = Date.now();
    this.pruneIfDue(now);

    if (this.isBanned(ip, now)) {
      return false;
    }

    if (this.expectsResponseFromIP(ip)) {
      return true;
    }

    if (!this.rateLimiterIP.allows(ip, 1)) {
      this.metrics?.rateLimitHitIP.inc();

      this.ban(ip, now);

      return false;
    }

    if (!this.rateLimiterGlobal.allows(null, 1)) {
      this.metrics?.rateLimitHitTotal.inc();
      return false;
    }

    return true;
  }

  addExpectedResponse(ip: IPAddress): void {
    this.expectedResponsesByIP.set(ip, (this.expectedResponsesByIP.get(ip) ?? 0) + 1);
  }

  removeExpectedResponse(ip: IPAddress): void {
    const expectedResponses = this.expectedResponsesByIP.get(ip);
    if (expectedResponses !== undefined) {
      if (expectedResponses > 1) {
        this.expectedResponsesByIP.set(ip, expectedResponses - 1);
      } else {
        this.expectedResponsesByIP.delete(ip);
      }
    }
  }

  /** After a request initiated by us we expected a response from this IP */
  private expectsResponseFromIP(ip: IPAddress): boolean {
    return this.expectedResponsesByIP.has(ip);
  }

  private isBanned(ip: IPAddress, now: number): boolean {
    const bannedUntil = this.bannedIPs.get(ip);
    if (bannedUntil === undefined) {
      return false;
    }
    if (now < bannedUntil) {
      return true;
    }
    this.bannedIPs.delete(ip);
    return false;
  }

  private ban(ip: IPAddress, now: number): void {
    if (this.bannedIPs.size >= MAX_BANNED_IPS) {
      // All bans last equally long, so the first entry is the one that ends soonest
      const oldest = this.bannedIPs.keys().next().value;
      if (oldest !== undefined) {
        this.bannedIPs.delete(oldest);
      }
    }
    // Re-insert so the map stays ordered by ban time
    this.bannedIPs.delete(ip);
    this.bannedIPs.set(ip, now + this.banDurationMs);
  }

  /**
   * Drop per-IP limiter state that no longer limits anything and bans that have ended.
   * Without this, the per-IP limiter and the ban list keep one entry per source IP ever seen.
   */
  private pruneIfDue(now: number): void {
    if (now - this.lastPruneMs < PRUNE_INTERVAL_MS) {
      return;
    }
    this.lastPruneMs = now;

    this.rateLimiterIP.prune();
    for (const [ip, bannedUntil] of this.bannedIPs) {
      if (bannedUntil <= now) {
        this.bannedIPs.delete(ip);
      }
    }
  }
}
