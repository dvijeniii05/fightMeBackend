type WindowBucket = {
  count: number;
  resetAt: number;
};

export type RateLimitResult =
  | { allowed: true; remaining: number; resetAt: number }
  | { allowed: false; retryAfterSeconds: number; resetAt: number };

export class InMemoryRateLimiter {
  private readonly buckets = new Map<string, WindowBucket>();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;

  constructor(options: {
    maxRequests: number;
    windowMs: number;
    maxKeys?: number;
  }) {
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys ?? 10_000;
  }

  check(key: string, now = Date.now()): RateLimitResult {
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      if (this.buckets.size >= this.maxKeys) {
        this.prune(now);
      }
      const resetAt = now + this.windowMs;
      this.buckets.set(key, { count: 1, resetAt });
      return {
        allowed: true,
        remaining: Math.max(0, this.maxRequests - 1),
        resetAt,
      };
    }

    if (existing.count >= this.maxRequests) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((existing.resetAt - now) / 1000),
        ),
        resetAt: existing.resetAt,
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - existing.count),
      resetAt: existing.resetAt,
    };
  }

  private prune(now: number) {
    for (const [k, bucket] of this.buckets) {
      if (bucket.resetAt <= now) {
        this.buckets.delete(k);
      }
    }
    if (this.buckets.size >= this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) this.buckets.delete(oldestKey);
    }
  }
}

export const guestByIpLimiter = new InMemoryRateLimiter({
  maxRequests: 10,
  windowMs: 15 * 60 * 1000,
});

export const guestByInstallLimiter = new InMemoryRateLimiter({
  maxRequests: 5,
  windowMs: 15 * 60 * 1000,
});

export const nameCheckBySessionLimiter = new InMemoryRateLimiter({
  maxRequests: 30,
  windowMs: 60 * 1000,
});

export const oauthByIpLimiter = new InMemoryRateLimiter({
  maxRequests: 20,
  windowMs: 15 * 60 * 1000,
});

export const getClientIp = (req: Request, server?: Bun.Server): string => {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;

  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }

  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  const socketIp = server?.requestIP(req)?.address;
  if (socketIp) return socketIp;

  return "unknown";
};

export const rateLimitedResponse = (retryAfterSeconds: number) =>
  Response.json(
    {
      code: "RATE_LIMITED",
      message: "Too many requests. Please try again later.",
      retryAfterSeconds,
    },
    {
      status: 429,
      headers: { "Retry-After": String(retryAfterSeconds) },
    },
  );
