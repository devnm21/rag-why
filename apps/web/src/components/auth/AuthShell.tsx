import { ArrowDown, FileText } from "lucide-react";
import type { ReactNode } from "react";

interface AuthShellProps {
  children: ReactNode;
}

export function AuthShell({ children }: AuthShellProps) {
  return (
    <main className="auth-layout">
      <section className="auth-editorial">
        <div className="auth-brand">
          <p className="text-xl font-semibold text-[var(--text-primary)]">
            ViralLens
          </p>
          <p className="text-sm text-[var(--text-muted)]">Document Chat</p>
        </div>
        <div className="auth-editorial-main">
          <p className="auth-editorial-heading text-3xl font-semibold leading-tight text-[var(--text-primary)] min-[900px]:text-4xl">
            Answers with citations.
          </p>
          <p className="auth-editorial-support">
            Ask a question of your documents and see the exact sentence behind
            every claim.
          </p>
          <figure className="auth-demo">
            <div className="auth-demo-card">
              <div className="auth-demo-head">
                <span className="auth-demo-example">Example</span>
                <span className="auth-demo-file">
                  <FileText
                    className="auth-demo-file-icon"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  expense-policy.pdf · v2
                </span>
              </div>
              <p className="auth-demo-question">
                How long do I have to submit an expense?
              </p>
              <p className="auth-demo-answer">
                Submit it within <strong>30 days</strong> of the purchase
                date.{" "}
                <span className="auth-demo-citation" aria-label="Citation 1">
                  [1]
                </span>
              </p>
              <div className="auth-demo-link" aria-hidden="true">
                <span className="auth-demo-link-line" />
                <ArrowDown className="auth-demo-link-arrow" strokeWidth={1.75} />
              </div>
              <blockquote className="auth-demo-source">
                <p>
                  <span className="auth-demo-source-marker" aria-hidden="true">
                    [1]
                  </span>{" "}
                  “Employees must submit expense reports within{" "}
                  <mark>30 days</mark> of the purchase date.”
                </p>
                <footer className="auth-demo-source-meta">
                  <span className="auth-demo-chip">
                    expense-policy.pdf · v2
                  </span>
                  <span className="auth-demo-chip auth-demo-chip--page">
                    p. 4
                  </span>
                </footer>
              </blockquote>
            </div>
          </figure>
        </div>
      </section>
      <section className="auth-form-column">{children}</section>
    </main>
  );
}
