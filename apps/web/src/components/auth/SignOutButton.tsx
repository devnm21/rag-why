"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "../../lib/auth/client";

export function SignOutButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function handleSignOut() {
    if (pending) {
      return;
    }
    setFailed(false);
    setPending(true);
    try {
      const result = await authClient.signOut();
      if (result.error) {
        setFailed(true);
        setPending(false);
        return;
      }
      router.refresh();
      router.push("/sign-in");
      return;
    } catch {
      setFailed(true);
      setPending(false);
    }
  }

  return (
    <div>
      <button
        type="button"
        className="auth-button-secondary"
        onClick={handleSignOut}
        disabled={pending}
        aria-busy={pending}
      >
        {pending ? "Signing out…" : "Sign out"}
      </button>
      {failed ? (
        <p role="alert" className="auth-field-error">
          Couldn&apos;t sign out. Try again.
        </p>
      ) : null}
    </div>
  );
}
