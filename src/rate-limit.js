import { MailboxError } from './errors.js';

export class RateLimiter {
  constructor({ limit = 120, windowMs = 60_000 } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
    this.lastSweep = Date.now();
  }

  consume(key) {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const hits = (this.hits.get(key) ?? []).filter((time) => time > cutoff);

    if (hits.length >= this.limit) {
      throw new MailboxError(
        `rate limit reached, ${this.limit} tool calls per ${Math.round(this.windowMs / 1000)} seconds`,
        'RATE_LIMITED'
      );
    }

    hits.push(now);
    this.hits.set(key, hits);

    if (now - this.lastSweep > this.windowMs) {
      for (const [storedKey, times] of this.hits) {
        const live = times.filter((time) => time > cutoff);
        if (live.length === 0) this.hits.delete(storedKey);
        else this.hits.set(storedKey, live);
      }
      this.lastSweep = now;
    }
  }
}
