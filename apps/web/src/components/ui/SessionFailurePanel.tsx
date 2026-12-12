"use client";

import { useRouter } from "next/navigation";
import { useId } from "react";

interface SessionFailurePanelProps {
  headingAs?: "h1" | "h2";
}

export function SessionFailurePanel({
  headingAs = "h2",
}: SessionFailurePanelProps) {
  const router = useRouter();
  const headingId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const Heading = headingAs;

  return (
    <section className="auth-card" aria-labelledby={headingId}>
      <Heading id={headingId} className="text-2xl font-semibold">
        We couldn&apos;t check your session
      </Heading>
      <div className="mt-6">
        <button
          type="button"
          className="auth-button-primary"
          onClick={() => router.refresh()}
        >
          Try again
        </button>
      </div>
    </section>
  );
}
