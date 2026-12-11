import { describe, expect, it } from "vitest";
import {
  claimEpochRequest,
  createEpochRequestOwnership,
  isEpochCurrent,
  nextEpoch,
  releaseEpochRequest,
  type EpochRequestOwnership,
} from "./sessionEpoch";

describe("session epoch guard", () => {
  it("accepts a captured epoch while the session is unchanged", () => {
    const captured = 0;
    expect(isEpochCurrent(captured, captured)).toBe(true);
  });

  it("rejects a captured epoch after a bump (New chat / 401)", () => {
    let current = 0;
    const captured = current;
    current = nextEpoch(current);
    expect(isEpochCurrent(captured, current)).toBe(false);
    // A fresh capture after the bump is current again.
    expect(isEpochCurrent(current, current)).toBe(true);
    expect(nextEpoch(current)).toBe(current + 1);
  });
});

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * Mirror of the hook's send/retry shape: claim by captured epoch, await the
 * transport gate, write state only when the epoch is still current, and
 * release by captured epoch in `finally`.
 */
async function runGatedTurn(
  ownership: EpochRequestOwnership,
  capturedEpoch: number,
  currentEpoch: () => number,
  gate: Deferred<string>,
  writes: string[],
): Promise<"blocked" | "stale" | "completed"> {
  if (!claimEpochRequest(ownership, capturedEpoch)) {
    return "blocked";
  }
  try {
    const label = await gate.promise;
    if (!isEpochCurrent(capturedEpoch, currentEpoch())) {
      return "stale";
    }
    writes.push(label);
    return "completed";
  } finally {
    releaseEpochRequest(ownership, capturedEpoch);
  }
}

describe("epoch request ownership", () => {
  it("claims a free slot, blocks the same epoch, and releases only for the holder", () => {
    const ownership = createEpochRequestOwnership();
    expect(claimEpochRequest(ownership, 0)).toBe(true);
    expect(claimEpochRequest(ownership, 0)).toBe(false);
    expect(releaseEpochRequest(ownership, 1)).toBe(false);
    expect(ownership.heldEpoch).toBe(0);
    expect(releaseEpochRequest(ownership, 0)).toBe(true);
    expect(ownership.heldEpoch).toBeNull();
    expect(claimEpochRequest(ownership, 0)).toBe(true);
  });

  it("lets a fresh epoch claim over a stale holder", () => {
    const ownership = createEpochRequestOwnership();
    expect(claimEpochRequest(ownership, 0)).toBe(true);
    expect(claimEpochRequest(ownership, 1)).toBe(true);
    expect(ownership.heldEpoch).toBe(1);
    expect(releaseEpochRequest(ownership, 0)).toBe(false);
    expect(ownership.heldEpoch).toBe(1);
  });

  for (const kind of ["send", "retry"] as const) {
    it(`${kind}: a fresh epoch sends while the stale request settles, and the stale finally cannot drop it`, async () => {
      const ownership = createEpochRequestOwnership();
      const writes: string[] = [];
      let current = 0;

      const staleGate = deferred<string>();
      const stale = runGatedTurn(ownership, current, () => current, staleGate, writes);
      // Epoch 0 still holds the slot while unsettled.
      expect(claimEpochRequest(ownership, 0)).toBe(false);

      // New chat / 401 bump: epoch 1 claims immediately, epoch 0 still gated.
      current = nextEpoch(current);
      const freshEpoch = current;
      const freshGate = deferred<string>();
      const fresh = runGatedTurn(ownership, freshEpoch, () => current, freshGate, writes);
      expect(ownership.heldEpoch).toBe(freshEpoch);
      // A second click in the fresh epoch stays guarded.
      expect(claimEpochRequest(ownership, freshEpoch)).toBe(false);

      // Explicit settle order: the stale request finishes first in the background.
      staleGate.resolve(`${kind}-epoch-0`);
      expect(await stale).toBe("stale");
      expect(writes).toEqual([]);
      // Its finally did not release or cancel the fresh turn.
      expect(ownership.heldEpoch).toBe(freshEpoch);
      expect(claimEpochRequest(ownership, freshEpoch)).toBe(false);

      freshGate.resolve(`${kind}-epoch-1`);
      expect(await fresh).toBe("completed");
      expect(writes).toEqual([`${kind}-epoch-1`]);
      expect(ownership.heldEpoch).toBeNull();
      expect(claimEpochRequest(ownership, freshEpoch)).toBe(true);
      expect(releaseEpochRequest(ownership, freshEpoch)).toBe(true);
    });
  }
});
