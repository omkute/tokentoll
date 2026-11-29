/**
 * Bounded non-blocking semaphore protecting the gateway from unbounded
 * in-flight request growth under load spikes.
 */
export class ConcurrencyGate {
  private active = 0;

  constructor(private readonly maxConcurrent: number) {
    if (maxConcurrent < 1) {
      throw new Error("maxConcurrent must be >= 1");
    }
  }

  tryAcquire(): boolean {
    if (this.active >= this.maxConcurrent) {
      return false;
    }
    this.active += 1;
    return true;
  }

  release(): void {
    if (this.active > 0) {
      this.active -= 1;
    }
  }

  inFlight(): number {
    return this.active;
  }

  limit(): number {
    return this.maxConcurrent;
  }
}
