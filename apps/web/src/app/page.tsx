import { redirect } from "next/navigation";
import { AuthShell } from "../components/auth/AuthShell";
import { decideRoute } from "../lib/auth/routing";
import { getSessionProbe } from "../lib/auth/session";
import { getServerTheme } from "../lib/theme-server";
import { SessionFailurePanel } from "../components/ui/SessionFailurePanel";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await getSessionProbe();
  const decision = decideRoute("/", session.status);
  if (decision.kind === "redirect") {
    redirect(decision.to);
  }
  const theme = await getServerTheme();
  return (
    <AuthShell theme={theme}>
      <SessionFailurePanel />
    </AuthShell>
  );
}
