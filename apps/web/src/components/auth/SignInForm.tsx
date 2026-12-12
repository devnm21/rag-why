"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { authClient } from "../../lib/auth/client";
import {
  authFormErrorFromFields,
  authServiceUnavailableError,
  mapSignInError,
  type AuthFormErrorState,
} from "../../lib/auth/errors";
import { validateSignInFields } from "../../lib/auth/validation";
import type { Theme } from "../../lib/theme";
import { ThemeToggle } from "../ui/ThemeToggle";
import { ErrorSummary } from "./ErrorSummary";
import { useErrorSummaryFocus } from "./useErrorSummaryFocus";

export function SignInForm({ theme }: { theme: Theme }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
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
      validateSignInFields(trimmedEmail, password),
    );
    if (validationError) {
      focusSummaryOnNextError();
      setErrorState(validationError);
      return;
    }
    setErrorState(null);
    setPending(true);
    try {
      const result = await authClient.signIn.email({
        email: trimmedEmail,
        password,
      });
      if (result.error) {
        focusSummaryOnNextError();
        setErrorState(mapSignInError(result.error));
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

  return (
    <section className="auth-card" aria-labelledby="sign-in-title">
      <div className="auth-card-header">
        <h1 id="sign-in-title" className="text-2xl font-semibold">
          Sign in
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
          <label htmlFor="sign-in-email" className="auth-label">
            Email
          </label>
          <input
            id="sign-in-email"
            name="email"
            type="email"
            autoComplete="email"
            className="auth-input"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            aria-invalid={errorState?.email ? true : undefined}
            aria-describedby={
              errorState?.email ? "sign-in-email-error" : undefined
            }
          />
          {errorState?.email ? (
            <p id="sign-in-email-error" className="auth-field-error">
              {errorState.email}
            </p>
          ) : null}
        </div>
        <div className="auth-field">
          <label htmlFor="sign-in-password" className="auth-label">
            Password
          </label>
          <input
            id="sign-in-password"
            name="password"
            type="password"
            autoComplete="current-password"
            className="auth-input"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={errorState?.password ? true : undefined}
            aria-describedby={
              errorState?.password
                ? "form-error-summary sign-in-password-error"
                : undefined
            }
          />
          {errorState?.password ? (
            <p id="sign-in-password-error" className="auth-field-error">
              {errorState.password}
            </p>
          ) : null}
        </div>
        <button
          type="submit"
          className="auth-button-primary"
          disabled={pending}
          aria-busy={pending}
        >
          {pending ? "Signing in…" : "Sign in"}
        </button>
      </form>
      <div className="switch-row">
        <span>New here?</span>
        <Link className="switch-link" href="/sign-up">
          Create an account
        </Link>
      </div>
    </section>
  );
}
