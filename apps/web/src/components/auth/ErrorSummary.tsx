import type { RefObject } from "react";
import type { AuthFormErrorState } from "../../lib/auth/errors";

interface ErrorSummaryProps {
  errorState: AuthFormErrorState;
  summaryRef: RefObject<HTMLDivElement | null>;
}

export function ErrorSummary({ errorState, summaryRef }: ErrorSummaryProps) {
  const firstSummary = errorState.summary[0] ?? "";
  return (
    <div
      ref={summaryRef}
      id="form-error-summary"
      tabIndex={-1}
      role="alert"
      className="error-summary"
    >
      {errorState.summary.length > 1 ? (
        <ul className="list-disc pl-5">
          {errorState.summary.map((line) => (
            <li key={line}>
              <strong>{line}</strong>
            </li>
          ))}
        </ul>
      ) : (
        <p>
          <strong>{firstSummary}</strong>
        </p>
      )}
      {errorState.detail ? <p className="mt-1">{errorState.detail}</p> : null}
    </div>
  );
}
