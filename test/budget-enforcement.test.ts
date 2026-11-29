import { describe, expect, test } from "bun:test";

import {
  createBudgetLedger,
  type BudgetLedger,
  type BudgetReservation,
} from "../src/domain/budget-ledger.js";
import type { TenantRecord } from "../src/domain/tenant-identity.js";

function tenant(id: string, limitMicros?: number): TenantRecord {
  return {
    id,
    name: id,
    enabled: true,
    roles: [],
    keys: [],
    ...(limitMicros === undefined
      ? {}
      : { budget: { currency: "USD", limitMicros } }),
  };
}

function ledgerFor(limitMicros: number): BudgetLedger {
  return createBudgetLedger([tenant("acme", limitMicros), tenant("open")]);
}

function counters(ledger: BudgetLedger, tenantId = "acme") {
  const snapshot = ledger.inspect(tenantId);
  expect(snapshot).toBeDefined();
  return snapshot as NonNullable<typeof snapshot>;
}

function reserveOrThrow(
  ledger: BudgetLedger,
  projectedMicros: number | undefined,
  tenantId = "acme",
): BudgetReservation {
  const reservation = ledger.reserve(tenantId, projectedMicros);
  expect(reservation).toBeDefined();
  return reservation as BudgetReservation;
}

describe("budget reservation", () => {
  test("an exact fit is allowed and holds the whole limit", () => {
    const ledger = ledgerFor(1_000);
    const reservation = reserveOrThrow(ledger, 1_000);

    expect(reservation.status).toBe("active");
    expect(counters(ledger)).toEqual({
      limitMicros: 1_000n,
      consumedMicros: 0n,
      reservedMicros: 1_000n,
    });
    expect(ledger.reserve("acme", 1)).toBeUndefined();
  });

  test("a reservation one micro over the remainder is denied and holds nothing", () => {
    const ledger = ledgerFor(1_000);
    reserveOrThrow(ledger, 999);

    expect(ledger.reserve("acme", 2)).toBeUndefined();
    expect(ledger.reserve("acme", 1_001)).toBeUndefined();
    expect(counters(ledger).reservedMicros).toBe(999n);

    reserveOrThrow(ledger, 1);
    expect(counters(ledger).reservedMicros).toBe(1_000n);
  });

  test("two requests each needing the full budget yield exactly one winner", () => {
    const ledger = ledgerFor(1_000);
    const first = ledger.reserve("acme", 1_000);
    const second = ledger.reserve("acme", 1_000);

    expect(first).toBeDefined();
    expect(second).toBeUndefined();
    expect(counters(ledger).reservedMicros).toBe(1_000n);
  });

  test("64 concurrent reservations at the admission bound never overspend", () => {
    const ledger = ledgerFor(6_400);
    const granted: BudgetReservation[] = [];
    let denied = 0;
    for (let attempt = 0; attempt < 64 + 16; attempt++) {
      const reservation = ledger.reserve("acme", 100);
      if (reservation === undefined) denied++;
      else granted.push(reservation);
    }

    expect(granted).toHaveLength(64);
    expect(denied).toBe(16);
    expect(counters(ledger).reservedMicros).toBe(6_400n);
    expect(counters(ledger).consumedMicros).toBe(0n);
    for (const reservation of granted) ledger.release(reservation);
    expect(counters(ledger).reservedMicros).toBe(0n);
  });

  test("a zero limit admits only a zero projection", () => {
    const ledger = ledgerFor(0);

    expect(ledger.reserve("acme", 1)).toBeUndefined();
    const zero = reserveOrThrow(ledger, 0);
    expect(zero.status).toBe("active");
    expect(counters(ledger).reservedMicros).toBe(0n);
  });

  test("an unknown projection fails closed for a budgeted tenant", () => {
    const ledger = ledgerFor(1_000);

    expect(ledger.reserve("acme", undefined)).toBeUndefined();
    expect(ledger.reserve("acme", Number.MAX_SAFE_INTEGER + 1)).toBeUndefined();
    expect(ledger.reserve("acme", -1)).toBeUndefined();
    expect(ledger.reserve("acme", 1.5)).toBeUndefined();
    expect(counters(ledger)).toEqual({
      limitMicros: 1_000n,
      consumedMicros: 0n,
      reservedMicros: 0n,
    });
  });

  test("a tenant without a budget reserves, settles, and releases without counters", () => {
    const ledger = ledgerFor(1_000);
    const reservation = reserveOrThrow(ledger, undefined, "open");

    expect(reservation.status).toBe("unlimited");
    expect(reservation.projectedMicros).toBe(0);
    expect(ledger.inspect("open")).toBeUndefined();

    ledger.settle(reservation, Number.MAX_SAFE_INTEGER);
    ledger.release(reservation);
    expect(reservation.status).toBe("unlimited");
    expect(ledger.inspect("open")).toBeUndefined();
  });
});

describe("budget ledger growth", () => {
  test("the ledger holds only the entries created at startup", () => {
    const ledger = createBudgetLedger([tenant("acme", 1_000), tenant("open")]);

    expect(ledger.size).toBe(1);
    for (let attempt = 0; attempt < 100; attempt++) {
      ledger.release(ledger.reserve("acme", 1) as BudgetReservation);
      ledger.release(ledger.reserve("open", 1_000_000) as BudgetReservation);
      ledger.release(ledger.reserve("unknown", 1) as BudgetReservation);
    }

    expect(ledger.size).toBe(1);
    expect(ledger.inspect("unknown")).toBeUndefined();
    expect(counters(ledger)).toEqual({
      limitMicros: 1_000n,
      consumedMicros: 0n,
      reservedMicros: 0n,
    });
  });

  test("a foreign reservation object cannot move counters", () => {
    const ledger = ledgerFor(1_000);
    const foreign: BudgetReservation = {
      tenantId: "acme",
      projectedMicros: 1_000,
      status: "active",
    };

    ledger.settle(foreign, 1_000);
    ledger.release(foreign);

    expect(counters(ledger)).toEqual({
      limitMicros: 1_000n,
      consumedMicros: 0n,
      reservedMicros: 0n,
    });
  });
});

describe("budget settlement arithmetic", () => {
  test("a cost below the reservation refunds the difference", () => {
    const ledger = ledgerFor(1_000);
    const reservation = reserveOrThrow(ledger, 1_000);

    ledger.settle(reservation, 600);

    expect(counters(ledger)).toEqual({
      limitMicros: 1_000n,
      consumedMicros: 600n,
      reservedMicros: 0n,
    });
    reserveOrThrow(ledger, 400);
    expect(counters(ledger).reservedMicros).toBe(400n);
  });

  test("a cost equal to the reservation consumes it exactly", () => {
    const ledger = ledgerFor(1_000);
    const reservation = reserveOrThrow(ledger, 1_000);

    ledger.settle(reservation, 1_000);

    expect(counters(ledger).consumedMicros).toBe(1_000n);
    expect(counters(ledger).reservedMicros).toBe(0n);
    expect(ledger.reserve("acme", 1)).toBeUndefined();
  });

  test("a cost above the reservation records an unclamped overage", () => {
    const ledger = ledgerFor(1_000);
    const reservation = reserveOrThrow(ledger, 1_000);

    ledger.settle(reservation, 1_200);

    const after = counters(ledger);
    expect(after.consumedMicros).toBe(1_200n);
    expect(after.consumedMicros).toBeGreaterThan(after.limitMicros);
    expect(after.reservedMicros).toBe(0n);
    expect(ledger.reserve("acme", 1)).toBeUndefined();
  });

  test("a present zero cost refunds the full reservation", () => {
    const ledger = ledgerFor(1_000);
    const reservation = reserveOrThrow(ledger, 1_000);

    ledger.settle(reservation, 0);

    expect(counters(ledger)).toEqual({
      limitMicros: 1_000n,
      consumedMicros: 0n,
      reservedMicros: 0n,
    });
    reserveOrThrow(ledger, 1_000);
    expect(counters(ledger).reservedMicros).toBe(1_000n);
  });

  test("an unknown cost consumes the full reservation", () => {
    const ledger = ledgerFor(1_000);
    const reservation = reserveOrThrow(ledger, 1_000);

    ledger.settle(reservation, undefined);

    expect(counters(ledger)).toEqual({
      limitMicros: 1_000n,
      consumedMicros: 1_000n,
      reservedMicros: 0n,
    });
    expect(ledger.reserve("acme", 1)).toBeUndefined();
  });

  test("aggregation stays exact past the safe integer range", () => {
    const ledger = ledgerFor(Number.MAX_SAFE_INTEGER);
    const first = reserveOrThrow(ledger, Number.MAX_SAFE_INTEGER);

    ledger.settle(first, undefined);

    const after = counters(ledger);
    expect(after.consumedMicros).toBe(9_007_199_254_740_991n);
    expect(after.reservedMicros).toBe(0n);
    expect(ledger.reserve("acme", 1)).toBeUndefined();
  });

  test("late settlement after release changes nothing", () => {
    const ledger = ledgerFor(1_000);
    const reservation = reserveOrThrow(ledger, 1_000);

    ledger.release(reservation);
    ledger.settle(reservation, 600);
    ledger.release(reservation);

    expect(reservation.status).toBe("released");
    expect(counters(ledger)).toEqual({
      limitMicros: 1_000n,
      consumedMicros: 0n,
      reservedMicros: 0n,
    });
    reserveOrThrow(ledger, 1_000);
    expect(counters(ledger).reservedMicros).toBe(1_000n);
  });

  test("only the first outcome of a reservation wins", () => {
    const ledger = ledgerFor(1_000);
    const reservation = reserveOrThrow(ledger, 1_000);

    ledger.settle(reservation, 700);
    ledger.settle(reservation, 700);
    ledger.release(reservation);

    expect(reservation.status).toBe("settled");
    expect(counters(ledger)).toEqual({
      limitMicros: 1_000n,
      consumedMicros: 700n,
      reservedMicros: 0n,
    });
  });
});
