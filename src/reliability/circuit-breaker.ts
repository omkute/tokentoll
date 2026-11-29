export type CircuitState = "closed" | "open" | "half_open";

export interface CircuitBreakerOptions {
  readonly failureThreshold: number;
  readonly failureWindowMs: number;
  readonly resetTimeoutMs: number;
  readonly halfOpenLimit: number;
}

interface ProviderCircuit {
  state: CircuitState;
  failureTimestamps: number[];
  openedAt: number;
  halfOpenInFlight: number;
}

export interface CircuitSnapshot {
  readonly provider: string;
  readonly state: CircuitState;
  readonly recentFailures: number;
}

export class CircuitBreakerRegistry {
  private readonly circuits = new Map<string, ProviderCircuit>();

  constructor(private readonly options: CircuitBreakerOptions) {}

  private getOrCreate(provider: string): ProviderCircuit {
    let entry = this.circuits.get(provider);
    if (!entry) {
      entry = {
        state: "closed",
        failureTimestamps: [],
        openedAt: 0,
        halfOpenInFlight: 0,
      };
      this.circuits.set(provider, entry);
    }
    return entry;
  }

  canExecute(provider: string, now = Date.now()): boolean {
    const circuit = this.getOrCreate(provider);
    if (circuit.state === "closed") {
      return true;
    }
    if (circuit.state === "open") {
      if (now - circuit.openedAt >= this.options.resetTimeoutMs) {
        circuit.state = "half_open";
        circuit.halfOpenInFlight = 1;
        return true;
      }
      return false;
    }
    if (circuit.halfOpenInFlight < this.options.halfOpenLimit) {
      circuit.halfOpenInFlight += 1;
      return true;
    }
    return false;
  }

  recordSuccess(provider: string): void {
    const circuit = this.getOrCreate(provider);
    circuit.state = "closed";
    circuit.failureTimestamps = [];
    circuit.openedAt = 0;
    circuit.halfOpenInFlight = 0;
  }

  recordFailure(provider: string, now = Date.now()): void {
    const circuit = this.getOrCreate(provider);
    if (circuit.state === "half_open") {
      circuit.state = "open";
      circuit.openedAt = now;
      circuit.halfOpenInFlight = 0;
      return;
    }
    const cutoff = now - this.options.failureWindowMs;
    circuit.failureTimestamps = circuit.failureTimestamps.filter(
      (ts) => ts >= cutoff,
    );
    circuit.failureTimestamps.push(now);
    if (circuit.failureTimestamps.length >= this.options.failureThreshold) {
      circuit.state = "open";
      circuit.openedAt = now;
      circuit.halfOpenInFlight = 0;
    }
  }

  snapshot(now = Date.now()): CircuitSnapshot[] {
    const cutoff = now - this.options.failureWindowMs;
    const result: CircuitSnapshot[] = [];
    for (const [provider, circuit] of this.circuits.entries()) {
      result.push({
        provider,
        state: circuit.state,
        recentFailures: circuit.failureTimestamps.filter((ts) => ts >= cutoff)
          .length,
      });
    }
    return result;
  }
}
