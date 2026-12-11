import { redirect } from "next/navigation";
import { AuthShell } from "../../components/auth/AuthShell";
import { SignInForm } from "../../components/auth/SignInForm";
import { SessionFailurePanel } from "../../components/ui/SessionFailurePanel";
import { decideRoute } from "../../lib/auth/routing";
import { getSessionProbe } from "../../lib/auth/session";
import { getServerTheme } from "../../lib/theme-server";

export const dynamic = "force-dynamic";

export default async function SignInPage() {
  const session = await getSessionProbe();
  const decision = decideRoute("/sign-in", session.status);
  if (decision.kind === "redirect") {
    redirect(decision.to);
  }
  const theme = await getServerTheme();
  if (decision.kind === "session-failure") {
    return (
      <AuthShell theme={theme}>
        <SessionFailurePanel />
      </AuthShell>
    );
  }
  return (
    <AuthShell theme={theme}>
      <SignInForm />
    </AuthShell>
  );
}
