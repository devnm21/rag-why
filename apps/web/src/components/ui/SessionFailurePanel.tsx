"use client";

import { useRouter } from "next/navigation";
import { useId } from "react";
import type { Theme } from "../../lib/theme";
import { ThemeToggle } from "./ThemeToggle";

export function SessionFailurePanel({ theme }: { theme: Theme }) {
  const router = useRouter();
  const headingId = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  return (
    <section className="auth-card" aria-labelledby={headingId}>
      <div className="auth-card-header">
        <h1 id={headingId} className="text-2xl font-semibold">
          We couldn&apos;t check your session
        </h1>
        <ThemeToggle initialTheme={theme} />
      </div>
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
