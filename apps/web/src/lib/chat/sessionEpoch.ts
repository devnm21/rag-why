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
