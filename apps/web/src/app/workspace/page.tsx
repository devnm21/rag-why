import { redirect } from "next/navigation";
import { SignOutButton } from "../../components/auth/SignOutButton";
import { SessionFailurePanel } from "../../components/ui/SessionFailurePanel";
import { ThemeToggle } from "../../components/ui/ThemeToggle";
import { decideRoute } from "../../lib/auth/routing";
import { getSessionProbe } from "../../lib/auth/session";
import { getServerTheme } from "../../lib/theme-server";

export const dynamic = "force-dynamic";

export default async function WorkspacePage() {
  const session = await getSessionProbe();
  const decision = decideRoute("/workspace", session.status);
  if (decision.kind === "redirect") {
    redirect(decision.to);
  }
  const theme = await getServerTheme();

  if (decision.kind === "session-failure") {
    return (
      <main className="workspace-layout">
        <div className="workspace-shell">
          <div className="workspace-toolbar">
            <ThemeToggle initialTheme={theme} />
          </div>
          <SessionFailurePanel headingAs="h1" />
        </div>
      </main>
    );
  }

  return (
    <main className="workspace-layout">
      <div className="workspace-shell">
        <div className="workspace-toolbar">
          <ThemeToggle initialTheme={theme} />
        </div>
        <section className="workspace-card" aria-labelledby="workspace-title">
          <h1 id="workspace-title" className="text-2xl font-semibold">
            Document workspace
          </h1>
          <p className="mt-3 text-[15px] leading-relaxed text-[var(--text-secondary)]">
            You are signed in. Document upload and chat are not on this
            screen.
          </p>
          {session.status === "authenticated" && session.email ? (
            <p className="mt-4 text-[15px] text-[var(--text-primary)]">
              {session.email}
            </p>
          ) : null}
          <div className="mt-6">
            <SignOutButton />
          </div>
        </section>
      </div>
    </main>
  );
}
