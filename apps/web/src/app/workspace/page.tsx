import { redirect } from "next/navigation";
import { SessionFailurePanel } from "../../components/ui/SessionFailurePanel";
import { ThemeToggle } from "../../components/ui/ThemeToggle";
import { WorkspaceShell } from "../../components/workspace/WorkspaceShell";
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
    <WorkspaceShell
      email={session.status === "authenticated" ? session.email : null}
      initialTheme={theme}
      documents={[]}
    />
  );
}
