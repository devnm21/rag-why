"use client";

import { ChevronDown, User } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { SignOutButton } from "../auth/SignOutButton";

type AccountMenuProps = {
  email: string | null;
};

/**
 * Compact account dropdown for the vault footer. The trigger is a single
 * icon button; the menu (opened upward, since the footer sits at the bottom
 * of the vault) carries the signed-in email and the sign-out action.
 * Escape restores focus to the trigger, outside pointer/focus dismisses,
 * and dismissal is held while a sign-out is pending so pending/error
 * state stays visible.
 */
export function AccountMenu({ email }: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const [signOutPending, setSignOutPending] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = `account-menu-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const pendingRef = useRef(false);
  pendingRef.current = signOutPending;

  const handlePendingChange = useCallback((pending: boolean) => {
    setSignOutPending(pending);
  }, []);
  const handleErrorChange = useCallback((failed: boolean) => {
    setSignOutFailed(failed);
  }, []);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    if (pendingRef.current) {
      return;
    }
    setOpen(false);
    if (restoreFocus) {
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, []);

  // Outside pointer dismiss (focus lands wherever the user clicked).
  useEffect(() => {
    if (!open) {
      return;
    }
    function handlePointerDown(event: PointerEvent) {
      const root = rootRef.current;
      if (root && event.target instanceof Node && !root.contains(event.target)) {
        closeMenu(false);
      }
    }
    function handleFocusIn(event: FocusEvent) {
      const root = rootRef.current;
      if (
        root &&
        event.target instanceof Node &&
        !root.contains(event.target)
      ) {
        closeMenu(false);
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && event.target instanceof Node && rootRef.current?.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
      }
    }
    document.addEventListener("keydown", handleEscape, true);
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("focusin", handleFocusIn);
    return () => {
      document.removeEventListener("keydown", handleEscape, true);
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("focusin", handleFocusIn);
    };
  }, [open, closeMenu]);

  // A failed sign-out re-enables its button; return focus to it so the
  // error stays in the keyboard path and visible inside the open menu.
  useEffect(() => {
    if (open) {
      menuRef.current
        ?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')
        ?.focus({ preventScroll: true });
    }
  }, [open, signOutFailed]);

  function focusMenuItem() {
    menuRef.current
      ?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')
      ?.focus({ preventScroll: true });
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!open) {
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      // Single menu item: both arrows land on it and cycle in place.
      event.preventDefault();
      focusMenuItem();
    }
  }

  const initial = email?.trim().charAt(0).toUpperCase();
  const showInitial = initial !== undefined && initial !== "" && /[A-Z0-9]/i.test(initial);

  return (
    <div className="ws-account-menu" ref={rootRef} onKeyDown={handleKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className="ws-account-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label="Account menu"
        title="Account menu"
        onClick={() => {
          if (open) {
            closeMenu(true);
          } else {
            setOpen(true);
          }
        }}
      >
        <span className="ws-account-avatar" aria-hidden="true">
          {showInitial ? (
            initial
          ) : (
            <User className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          )}
        </span>
        <ChevronDown className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Account"
          className="ws-account-dropdown"
        >
          {email ? (
            <div className="ws-account-email" role="presentation">
              <span className="ws-account-email-label">Signed in as</span>
              <span className="ws-account-email-address">{email}</span>
            </div>
          ) : null}
          <SignOutButton
            menuItem
            onPendingChange={handlePendingChange}
            onErrorChange={handleErrorChange}
          />
        </div>
      ) : null}
    </div>
  );
}
