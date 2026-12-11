export interface AuthFieldErrors {
  email?: string;
  password?: string;
  confirmPassword?: string;
}

export function isValidEmailAddress(email: string): boolean {
  const trimmed = email.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) {
    return false;
  }
  const parts = trimmed.split("@");
  if (parts.length !== 2) {
    return false;
  }
  const local = parts[0] ?? "";
  const domain = parts[1] ?? "";
  if (local.length === 0 || domain.length === 0) {
    return false;
  }
  if (domain.startsWith(".") || domain.endsWith(".")) {
    return false;
  }
  const lastDot = domain.lastIndexOf(".");
  if (lastDot < 1 || lastDot === domain.length - 1) {
    return false;
  }
  return true;
}

export function passwordLengthError(
  password: string,
): string | undefined {
  return password.length < 8 || password.length > 128
    ? "Use 8 to 128 characters."
    : undefined;
}

export function validateSignInFields(
  email: string,
  password: string,
): AuthFieldErrors {
  const errors: AuthFieldErrors = {};
  if (!isValidEmailAddress(email)) {
    errors.email = "Enter a valid email address.";
  }
  const passwordError = passwordLengthError(password);
  if (passwordError) {
    errors.password = passwordError;
  }
  return errors;
}

export function validateSignUpFields(
  email: string,
  password: string,
  confirmPassword: string,
): AuthFieldErrors {
  const errors = validateSignInFields(email, password);
  if (confirmPassword !== password) {
    errors.confirmPassword = "Passwords do not match.";
  }
  return errors;
}
