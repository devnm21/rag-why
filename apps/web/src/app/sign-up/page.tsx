import { redirect } from "next/navigation";
import { AuthShell } from "../../components/auth/AuthShell";
import { SignUpForm } from "../../components/auth/SignUpForm";
import { SessionFailurePanel } from "../../components/ui/SessionFailurePanel";
import { decideRoute } from "../../lib/auth/routing";
import { getSessionProbe } from "../../lib/auth/session";
import { getServerTheme } from "../../lib/theme-server";

export const dynamic = "force-dynamic";

export default async function SignUpPage() {
  const session = await getSessionProbe();
  const decision = decideRoute("/sign-up", session.status);
  if (decision.kind === "redirect") {
    redirect(decision.to);
  }
  const theme = await getServerTheme();
  if (decision.kind === "session-failure") {
    return (
      <AuthShell>
        <SessionFailurePanel theme={theme} />
      </AuthShell>
    );
  }
  return (
    <AuthShell>
      <SignUpForm theme={theme} />
    </AuthShell>
  );
}
