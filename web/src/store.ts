/** Latest values, and how old each one is right now. */

export type Freshness = "live" | "stale" | "lost" | "none";
export type Limits = Record<string, readonly [staleMs: number, lostMs: number]>;
export type Entries = Record<string, [value: unknown, stampMs: number]>;

/** Per group: age at which a value is marked stale, then removed (ms). */
export const DEFAULT_LIMITS: Limits = {
  attitude: [500, 2000],
  heading: [500, 2000],
  local: [1000, 4000],
  position: [2000, 6000],
  velocity: [1000, 4000],
  battery: [5000, 15000],
  link: [3000, 10000],
  gps: [3000, 10000],
  status: [3000, 10000],
  detections: [500, 1500],
  warnings: [3000, 10000],
  custom: [2000, 6000],
};
const FALLBACK = [1000, 4000] as const;
/** A layout may loosen limits up to here, but can never switch them off. */
export const MAX_LIMIT_MS = 60_000;

/**
 * Maps the sender's clock onto ours, like NTP: of recent round trips, the
 * fastest one gives the best estimate. Its error is at most half that trip.
 */
export class Clock {
  private samples: { rtt: number; offset: number }[] = [];
  private fallback: number | null = null;

  pong(sentAt: number, senderTime: number, now: number): void {
    const rtt = now - sentAt;
    if (!(rtt >= 0) || !Number.isFinite(senderTime)) return;
    this.samples.push({ rtt, offset: senderTime - (sentAt + now) / 2 });
    if (this.samples.length > 15) this.samples.shift();
  }

  /** Rough estimate from a message's send time, used until the first pong. */
  hint(senderTime: number, now: number): void {
    const offset = senderTime - now;
    if (this.fallback === null || offset > this.fallback) this.fallback = offset;
  }

  senderNow(now: number): number {
    let best: { rtt: number; offset: number } | undefined;
    for (const s of this.samples) if (!best || s.rtt < best.rtt) best = s;
    return now + (best?.offset ?? this.fallback ?? 0);
  }

  reset(): void {
    this.samples = [];
    this.fallback = null;
  }
}

export class Store {
  readonly clock = new Clock();
  private values = new Map<string, { value: unknown; stamp: number }>();
  private limits: Limits = DEFAULT_LIMITS;

  setLimits(overrides: Limits = {}): void {
    this.limits = { ...DEFAULT_LIMITS, ...overrides };
  }

  apply(entries: Entries): void {
    for (const [path, [value, stamp]] of Object.entries(entries))
      this.values.set(path, { value, stamp });
  }

  /** Replace everything: the sender told us its complete state. */
  replace(entries: Entries): void {
    this.values.clear();
    this.apply(entries);
  }

  /** Value regardless of age. Widgets never get this; see hud.ts. */
  raw(path: string): unknown {
    return this.values.get(path)?.value ?? null;
  }

  age(path: string, now: number): number {
    const e = this.values.get(path);
    return e ? Math.max(0, this.clock.senderNow(now) - e.stamp) : Infinity;
  }

  freshness(path: string, now: number): Freshness {
    const e = this.values.get(path);
    if (!e || e.value === null || e.value === undefined) return "none";
    const group = path.split(".", 1)[0]!;
    if (group === "home") return "live"; // a fixed place, it does not age
    const [stale, lost] = this.limits[group] ?? FALLBACK;
    const age = this.age(path, now);
    // Written so that a NaN age counts as lost, not live.
    if (age <= stale) return "live";
    return age <= lost ? "stale" : "lost";
  }
}
