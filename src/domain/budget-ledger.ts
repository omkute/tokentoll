import type { TenantRecord } from "./tenant-identity.js";

/**
 * Lifecycle of one reservation. Only the first terminal outcome counts:
 * a settled or released reservation is inert, so a late completion after a
 * release cannot change consumption. An unlimited reservation never carries
 * state because its tenant has no budget.
 */
export type BudgetReservationStatus =
  "active" | "settled" | "released" | "unlimited";

/**
 * Opaque handle issued by `reserve`. Callers only pass it back to `settle`
 * or `release`; the mutable state stays inside the ledger.
 */
export interface BudgetReservation {
  readonly tenantId: string;
  readonly projectedMicros: number;
  readonly status: BudgetReservationStatus;
}

/** Exact, read-only view of one tenant's counters. In-process only. */
export interface BudgetEntrySnapshot {
  readonly limitMicros: bigint;
  readonly consumedMicros: bigint;
  readonly reservedMicros: bigint;
}

/**
 * Narrow reservation seam. Storage-agnostic by construction: a later
 * implementation can back `reserve` with an atomic remote compare-and-set
 * while `settle` and `release` keep these exact semantics.
 */
export interface BudgetLedger {
  /**
   * Synchronous check-and-mutate. Returns `undefined` — deny — when the
   * tenant has a budget and the projection cannot fit, including an unknown
   * projection. A tenant without a budget gets an inert reservation, so
   * unlimited tenants never observe a projection failure.
   */
  reserve(
    tenantId: string,
    projectedMicros: number | undefined,
  ): BudgetReservation | undefined;
  /**
   * First outcome wins. `actualMicros` present consumes that amount and
   * refunds the difference; `undefined` consumes the full reservation for a
   * completed record with unknown cost; both are no-ops after `release`.
   */
  settle(
    reservation: BudgetReservation,
    actualMicros: number | undefined,
  ): void;
  /** First outcome wins. Refunds the full reservation; later calls do nothing. */
  release(reservation: BudgetReservation): void;
  /** Exact counters for one tenant, or `undefined` when it has no budget. */
  inspect(tenantId: string): BudgetEntrySnapshot | undefined;
  /** Number of budgeted tenants; fixed at creation and never grown later. */
  readonly size: number;
}

interface LedgerEntry {
  limitMicros: bigint;
  consumedMicros: bigint;
  reservedMicros: bigint;
}

class Reservation implements BudgetReservation {
  readonly tenantId: string;
  readonly projectedMicros: number;
  #status: BudgetReservationStatus;
  readonly #entry: LedgerEntry | undefined;

  constructor(
    tenantId: string,
    projectedMicros: number,
    entry: LedgerEntry | undefined,
    status: BudgetReservationStatus,
  ) {
    this.tenantId = tenantId;
    this.projectedMicros = projectedMicros;
    this.#entry = entry;
    this.#status = status;
  }

  get status(): BudgetReservationStatus {
    return this.#status;
  }

  get entry(): LedgerEntry | undefined {
    return this.#entry;
  }

  finalize(status: "settled" | "released"): void {
    if (this.#status !== "active") return;
    this.#status = status;
  }
}

/**
 * In-memory, tenant-scoped reservation ledger.
 *
 * One entry per tenant with a configured budget, created from the validated
 * registry at construction. Entries are never created or removed afterwards,
 * so the ledger cannot grow at request time. Every operation is synchronous
 * and allocation-light: no I/O, timers, workers, queues, telemetry, or
 * handles, and aggregation is exact `BigInt` arithmetic with no clamp or
 * wrap. Counters live for the process lifetime and reset on restart.
 */
export function createBudgetLedger(
  tenants: readonly TenantRecord[],
): BudgetLedger {
  const entries = new Map<string, LedgerEntry>();
  for (const tenant of tenants) {
    const budget = tenant.budget;
    if (budget === undefined) continue;
    entries.set(tenant.id, {
      limitMicros: BigInt(budget.limitMicros),
      consumedMicros: 0n,
      reservedMicros: 0n,
    });
  }

  const resolve = (reservation: BudgetReservation): Reservation | undefined =>
    reservation instanceof Reservation ? reservation : undefined;

  return Object.freeze({
    reserve(
      tenantId: string,
      projectedMicros: number | undefined,
    ): BudgetReservation | undefined {
      const entry = entries.get(tenantId);
      if (entry === undefined) {
        // Unlimited tenant: never deny, never track, never grow the ledger.
        return new Reservation(
          tenantId,
          projectedMicros ?? 0,
          undefined,
          "unlimited",
        );
      }
      if (
        projectedMicros === undefined ||
        !Number.isSafeInteger(projectedMicros) ||
        projectedMicros < 0
      ) {
        // No projection means no bound: fail closed instead of under-reserving.
        return undefined;
      }
      const projected = BigInt(projectedMicros);
      if (
        entry.consumedMicros + entry.reservedMicros + projected >
        entry.limitMicros
      ) {
        return undefined;
      }
      entry.reservedMicros += projected;
      return new Reservation(tenantId, projectedMicros, entry, "active");
    },

    settle(
      reservation: BudgetReservation,
      actualMicros: number | undefined,
    ): void {
      const issued = resolve(reservation);
      if (issued === undefined) return;
      if (issued.status !== "active") return;
      const entry = issued.entry;
      if (entry === undefined) {
        issued.finalize("settled");
        return;
      }
      const projected = BigInt(issued.projectedMicros);
      entry.reservedMicros -= projected;
      const known =
        actualMicros !== undefined &&
        Number.isSafeInteger(actualMicros) &&
        actualMicros >= 0;
      // Unknown cost consumes the full reservation rather than counting as
      // free; a known cost — including zero — consumes exactly itself and the
      // difference is refunded. Overage is recorded unclamped.
      entry.consumedMicros += known ? BigInt(actualMicros) : projected;
      issued.finalize("settled");
    },

    release(reservation: BudgetReservation): void {
      const issued = resolve(reservation);
      if (issued === undefined) return;
      if (issued.status !== "active") return;
      const entry = issued.entry;
      if (entry !== undefined) {
        entry.reservedMicros -= BigInt(issued.projectedMicros);
      }
      issued.finalize("released");
    },

    inspect(tenantId: string): BudgetEntrySnapshot | undefined {
      const entry = entries.get(tenantId);
      if (entry === undefined) return undefined;
      return Object.freeze({
        limitMicros: entry.limitMicros,
        consumedMicros: entry.consumedMicros,
        reservedMicros: entry.reservedMicros,
      });
    },

    get size(): number {
      return entries.size;
    },
  });
}
