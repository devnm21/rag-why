import { redirect } from "next/navigation";
import { SessionFailurePanel } from "../../components/ui/SessionFailurePanel";
import { ThemeToggle } from "../../components/ui/ThemeToggle";
import { WorkspaceShell } from "../../components/workspace/WorkspaceShell";
import { decideRoute } from "../../lib/auth/routing";
import { getSessionProbe } from "../../lib/auth/session";
import { getServerTheme } from "../../lib/theme-server";
import { isConversationId } from "../../lib/chat/turnView";

export const dynamic = "force-dynamic";

type WorkspacePageProps = {
  searchParams?: Promise<{ conversation?: string | string[] | undefined }>;
};

export default async function WorkspacePage({ searchParams }: WorkspacePageProps) {
  const params = searchParams ? await searchParams : undefined;
  const rawConversation = Array.isArray(params?.conversation)
    ? params.conversation[0]
    : params?.conversation;
  const initialConversationId = isConversationId(rawConversation) ? rawConversation : null;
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
      initialConversationId={initialConversationId}
    />
  );
}
