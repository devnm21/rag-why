"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { authClient } from "../../lib/auth/client";

type SignOutButtonProps = {
  /** Render as a compact menu item inside the account dropdown. */
  menuItem?: boolean;
  onPendingChange?: (pending: boolean) => void;
  onErrorChange?: (failed: boolean) => void;
};

export function SignOutButton({
  menuItem = false,
  onPendingChange,
  onErrorChange,
}: SignOutButtonProps) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    onPendingChange?.(pending);
  }, [pending, onPendingChange]);

  useEffect(() => {
    onErrorChange?.(failed);
  }, [failed, onErrorChange]);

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
    <div className={menuItem ? "ws-account-signout" : undefined}>
      <button
        type="button"
        role={menuItem ? "menuitem" : undefined}
        className={menuItem ? "ws-account-menu-item" : "auth-button-secondary"}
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
