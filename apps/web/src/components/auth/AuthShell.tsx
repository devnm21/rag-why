import type { ReactNode } from "react";
import type { Theme } from "../../lib/theme";
import { ThemeToggle } from "../ui/ThemeToggle";

interface AuthShellProps {
  theme: Theme;
  children: ReactNode;
}

export function AuthShell({ theme, children }: AuthShellProps) {
  return (
    <main className="auth-layout">
      <section className="auth-editorial">
        <p className="text-xl font-semibold text-[var(--text-primary)]">
          ViralLens
        </p>
        <p className="text-sm text-[var(--text-muted)]">Document Chat</p>
        <p className="auth-editorial-heading mt-10 text-3xl font-semibold leading-tight text-[var(--text-primary)] min-[900px]:text-4xl">
          Answers with citations.
        </p>
      </section>
      <section className="auth-form-column">
        <div className="auth-form-toolbar">
          <ThemeToggle initialTheme={theme} />
        </div>
        {children}
      </section>
    </main>
  );
}
