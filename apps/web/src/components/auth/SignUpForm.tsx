"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { authClient } from "../../lib/auth/client";
import {
  authFormErrorFromFields,
  authServiceUnavailableError,
  mapSignUpError,
  type AuthFormErrorState,
} from "../../lib/auth/errors";
import { validateSignUpFields } from "../../lib/auth/validation";
import type { Theme } from "../../lib/theme";
import { ThemeToggle } from "../ui/ThemeToggle";
import { ErrorSummary } from "./ErrorSummary";
import { useErrorSummaryFocus } from "./useErrorSummaryFocus";

export function SignUpForm({ theme }: { theme: Theme }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [errorState, setErrorState] =
    useState<AuthFormErrorState | null>(null);
  const { summaryRef, focusSummaryOnNextError } =
    useErrorSummaryFocus(errorState);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) {
      return;
    }
    const trimmedEmail = email.trim();
    const validationError = authFormErrorFromFields(
      validateSignUpFields(trimmedEmail, password, confirmPassword),
    );
    if (validationError) {
      focusSummaryOnNextError();
      setErrorState(validationError);
      return;
    }
    setErrorState(null);
    setPending(true);
    try {
      const result = await authClient.signUp.email({
        name: "Vault owner",
        email: trimmedEmail,
        password,
      });
      if (result.error) {
        focusSummaryOnNextError();
        setErrorState(mapSignUpError(result.error));
        setPending(false);
        return;
      }
      router.refresh();
      router.push("/workspace");
      return;
    } catch {
      focusSummaryOnNextError();
      setErrorState(authServiceUnavailableError());
      setPending(false);
    }
  }

  const passwordDescribedBy = errorState?.password
    ? "form-error-summary sign-up-password-hint sign-up-password-error"
    : "sign-up-password-hint";

  return (
    <section className="auth-card" aria-labelledby="sign-up-title">
      <div className="auth-card-header">
        <h1 id="sign-up-title" className="text-2xl font-semibold">
          Create account
        </h1>
        <ThemeToggle initialTheme={theme} />
      </div>
      {errorState ? (
        <div className="mt-5">
          <ErrorSummary errorState={errorState} summaryRef={summaryRef} />
        </div>
      ) : null}
      <form noValidate onSubmit={handleSubmit} className="mt-6">
        <div className="auth-field">
          <label htmlFor="sign-up-email" className="auth-label">
            Email
          </label>
          <input
            id="sign-up-email"
            name="email"
            type="email"
            autoComplete="email"
            className="auth-input"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            aria-invalid={errorState?.email ? true : undefined}
            aria-describedby={
              errorState?.email ? "sign-up-email-error" : undefined
            }
          />
          {errorState?.email ? (
            <p id="sign-up-email-error" className="auth-field-error">
              {errorState.email}
            </p>
          ) : null}
        </div>
        <div className="auth-field">
          <label htmlFor="sign-up-password" className="auth-label">
            Password
            <span id="sign-up-password-hint" className="auth-hint">
              At least 8 characters.
            </span>
          </label>
          <input
            id="sign-up-password"
            name="password"
            type="password"
            autoComplete="new-password"
            className="auth-input"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={errorState?.password ? true : undefined}
            aria-describedby={passwordDescribedBy}
          />
          {errorState?.password ? (
            <p id="sign-up-password-error" className="auth-field-error">
              {errorState.password}
            </p>
          ) : null}
        </div>
        <div className="auth-field">
          <label htmlFor="sign-up-confirm-password" className="auth-label">
            Confirm password
          </label>
          <input
            id="sign-up-confirm-password"
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            className="auth-input"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            aria-invalid={errorState?.confirmPassword ? true : undefined}
            aria-describedby={
              errorState?.confirmPassword
                ? "sign-up-confirm-password-error"
                : undefined
            }
          />
          {errorState?.confirmPassword ? (
            <p
              id="sign-up-confirm-password-error"
              className="auth-field-error"
            >
              {errorState.confirmPassword}
            </p>
          ) : null}
        </div>
        <button
          type="submit"
          className="auth-button-primary"
          disabled={pending}
          aria-busy={pending}
        >
          {pending ? "Creating account…" : "Create account"}
        </button>
      </form>
      <div className="switch-row">
        <span>Already have an account?</span>
        <Link className="switch-link" href="/sign-in">
          Sign in
        </Link>
      </div>
    </section>
  );
}
