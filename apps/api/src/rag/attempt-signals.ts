const attemptControllers = new Map<string, AbortController>();

export function registerAttemptAbortSignal(attemptId: string): AbortSignal {
  const existing = attemptControllers.get(attemptId);
  if (existing) {
    return existing.signal;
  }
  const controller = new AbortController();
  attemptControllers.set(attemptId, controller);
  return controller.signal;
}

export function abortAttemptSignal(attemptId: string): void {
  const controller = attemptControllers.get(attemptId);
  if (controller) {
    controller.abort();
  }
}

export function clearAttemptAbortSignal(attemptId: string): void {
  attemptControllers.delete(attemptId);
}