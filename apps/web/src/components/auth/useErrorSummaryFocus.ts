import { useEffect, useRef } from "react";
import type { AuthFormErrorState } from "../../lib/auth/errors";

export function useErrorSummaryFocus(
  errorState: AuthFormErrorState | null,
) {
  const summaryRef = useRef<HTMLDivElement | null>(null);
  const shouldFocusRef = useRef(false);

  useEffect(() => {
    if (shouldFocusRef.current && errorState) {
      shouldFocusRef.current = false;
      summaryRef.current?.focus();
    }
  }, [errorState]);

  function focusSummaryOnNextError() {
    shouldFocusRef.current = true;
  }

  return { summaryRef, focusSummaryOnNextError };
}
