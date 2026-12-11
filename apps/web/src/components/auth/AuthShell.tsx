import type { ReactNode } from "react";
import type { Theme } from "../../lib/theme";
import { ThemeToggle } from "../ui/ThemeToggle";

interface AuthShellProps {
  theme: Theme;
  children: ReactNode;
}

const EDITORIAL_ITEMS = [
  "Every factual claim cites a verified passage.",
  "Your vault is yours alone.",
  "No evidence? No guessing.",
] as const;

export function AuthShell({ theme, children }: AuthShellProps) {
  return (
    <main className="auth-layout">
      <section className="auth-editorial">
        <p className="text-xl font-semibold text-[var(--text-primary)]">
          ViralLens
        </p>
        <p className="text-sm text-[var(--text-muted)]">Document Chat</p>
        <h1 className="auth-editorial-heading mt-10 text-3xl font-semibold leading-tight text-[var(--text-primary)] min-[900px]:text-4xl">
          Answers you can verify, page by page.
        </h1>
        <p className="mt-5 max-w-xl text-[15px] leading-relaxed text-[var(--text-secondary)]">
          Ask plain-language questions over contracts, policies, and financial
          tables. Every claim carries a citation to the page, or the answer
          says the documents do not support it.
        </p>
        <ol className="auth-editorial-list mt-8">
          {EDITORIAL_ITEMS.map((item, index) => (
            <li key={item} className="auth-editorial-item">
              <span aria-hidden="true" className="auth-editorial-number">
                {index + 1}
              </span>
              <span className="text-[15px] leading-relaxed text-[var(--text-primary)]">
                {item}
              </span>
            </li>
          ))}
        </ol>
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
