import type { AuthFieldErrors } from "./validation";

export interface AuthClientErrorLike {
  code?: string | undefined;
  status?: number | undefined;
}

export interface AuthFormErrorState {
  summary: string[];
  detail?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
}

const UNAVAILABLE_MESSAGE = "The auth service is unavailable. Try again.";
const GENERIC_MESSAGE =
  "The request was rejected. Check the fields and try again.";
const PASSWORD_LENGTH_MESSAGE = "Use 8 to 128 characters.";
const CREDENTIALS_MESSAGE = "Email or password is incorrect.";

export function authServiceUnavailableError(): AuthFormErrorState {
  return { summary: [UNAVAILABLE_MESSAGE] };
}

export function genericAuthError(): AuthFormErrorState {
  return { summary: [GENERIC_MESSAGE] };
}

export function authFormErrorFromFields(
  fields: AuthFieldErrors,
): AuthFormErrorState | null {
  const summary: string[] = [];
  if (fields.email) {
    summary.push(fields.email);
  }
  if (fields.password) {
    summary.push(fields.password);
  }
  if (fields.confirmPassword) {
    summary.push(fields.confirmPassword);
  }
  if (summary.length === 0) {
    return null;
  }
  const state: AuthFormErrorState = { summary };
  if (fields.email) {
    state.email = fields.email;
  }
  if (fields.password) {
    state.password = fields.password;
  }
  if (fields.confirmPassword) {
    state.confirmPassword = fields.confirmPassword;
  }
  return state;
}

function isPasswordLengthCode(code: string | undefined): boolean {
  return code === "PASSWORD_TOO_SHORT" || code === "PASSWORD_TOO_LONG";
}

function passwordLengthAuthError(): AuthFormErrorState {
  return {
    summary: [PASSWORD_LENGTH_MESSAGE],
    password: PASSWORD_LENGTH_MESSAGE,
  };
}

function isServerFailure(error: AuthClientErrorLike): boolean {
  return error.status !== undefined && error.status >= 500;
}

export function mapSignInError(
  error: AuthClientErrorLike | null | undefined,
): AuthFormErrorState {
  if (!error) {
    return genericAuthError();
  }
  if (isServerFailure(error)) {
    return authServiceUnavailableError();
  }
  if (isPasswordLengthCode(error.code)) {
    return passwordLengthAuthError();
  }
  if (error.code === "INVALID_EMAIL_OR_PASSWORD" || error.status === 401) {
    return {
      summary: [CREDENTIALS_MESSAGE],
      detail: "Check the address and try again.",
      password: CREDENTIALS_MESSAGE,
    };
  }
  return genericAuthError();
}

export function mapSignUpError(
  error: AuthClientErrorLike | null | undefined,
): AuthFormErrorState {
  if (!error) {
    return genericAuthError();
  }
  if (isServerFailure(error)) {
    return authServiceUnavailableError();
  }
  if (isPasswordLengthCode(error.code)) {
    return passwordLengthAuthError();
  }
  if (
    error.code === "USER_ALREADY_EXISTS" ||
    (error.status === 422 && error.code === "USER_ALREADY_EXISTS")
  ) {
    const message = "An account with this email already exists.";
    return { summary: [message], email: message };
  }
  return genericAuthError();
}
