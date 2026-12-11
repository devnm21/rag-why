/**
 * Session epoch guard. An async chat operation captures the epoch when it
 * starts; reset (New chat) and 401 bump it. After any await, a captured
 * epoch that no longer matches must not write chat state.
 */
export function isEpochCurrent(capturedEpoch: number, currentEpoch: number): boolean {
  return capturedEpoch === currentEpoch;
}

export function nextEpoch(currentEpoch: number): number {
  return currentEpoch + 1;
}

/**
 * Single in-flight slot owned by one epoch. Claim succeeds when the slot is
 * free or held by a different (stale) epoch, so a fresh conversation can send
 * while the previous request is still settling in the background. Release
 * clears the slot only when the holder is still the captured epoch, so a
 * stale finally cannot drop a newer epoch's ownership. No transport is
 * aborted here; the stale request finishes on its own and its state writes
 * stay fenced by `isEpochCurrent`.
 */
export type EpochRequestOwnership = {
  heldEpoch: number | null;
};

export function createEpochRequestOwnership(): EpochRequestOwnership {
  return { heldEpoch: null };
}

export function claimEpochRequest(ownership: EpochRequestOwnership, epoch: number): boolean {
  if (ownership.heldEpoch !== null && ownership.heldEpoch === epoch) {
    return false;
  }
  ownership.heldEpoch = epoch;
  return true;
}

export function releaseEpochRequest(ownership: EpochRequestOwnership, epoch: number): boolean {
  if (ownership.heldEpoch !== epoch) {
    return false;
  }
  ownership.heldEpoch = null;
  return true;
}
