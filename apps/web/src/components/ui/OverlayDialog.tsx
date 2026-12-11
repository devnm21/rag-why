import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";

type OverlayDialogProps = {
  title: string;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
  variant?: "centered" | "sheet" | "drawer";
  invokerRef?: RefObject<HTMLElement | null>;
};

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function OverlayDialog({
  title,
  closeLabel,
  onClose,
  children,
  variant = "centered",
  invokerRef,
}: OverlayDialogProps) {
  const headingId = `overlay-title-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const invokerSnapshot = useRef<HTMLElement | null>(null);

  if (invokerSnapshot.current === null) {
    invokerSnapshot.current =
      invokerRef?.current ??
      (typeof document === "undefined"
        ? null
        : document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null);
  }

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
    const invoker = invokerSnapshot.current;
    return () => {
      if (invoker && invoker.isConnected) {
        invoker.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) {
        return;
      }
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE),
      ).filter((element) => !element.hasAttribute("disabled"));
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) {
        return;
      }
      const active = document.activeElement;
      const inside = active instanceof Node && dialogRef.current.contains(active);
      if (!inside) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({ preventScroll: true });
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div className={`ws-dialog-backdrop ws-dialog-backdrop--${variant}`}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        className={`ws-dialog-panel ws-dialog-panel--${variant}`}
      >
        <div className="ws-dialog-header">
          <h2 id={headingId} className="ws-dialog-title">
            {title}
          </h2>
          <button
            ref={closeRef}
            type="button"
            className="ws-button-secondary ws-dialog-close"
            onClick={onClose}
            aria-label={closeLabel}
          >
            <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span>{closeLabel}</span>
          </button>
        </div>
        <div className="ws-dialog-body">{children}</div>
      </div>
    </div>
  );
}
