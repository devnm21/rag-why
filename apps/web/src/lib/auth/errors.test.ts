import { describe, expect, it } from "vitest";
import {
  authFormErrorFromFields,
  mapSignInError,
  mapSignUpError,
} from "./errors";

const RAW_MESSAGE = "raw server detail that must never ship";

describe("mapSignInError", () => {
  it("maps INVALID_EMAIL_OR_PASSWORD to the credentials sentence without the raw message", () => {
    const mapped = mapSignInError({
      code: "INVALID_EMAIL_OR_PASSWORD",
      status: 401,
      message: RAW_MESSAGE,
    } as { code?: string; status?: number });
    expect(mapped.summary).toEqual(["Email or password is incorrect."]);
    expect(mapped.detail).toBe("Check the address and try again.");
    expect(mapped.password).toBe("Email or password is incorrect.");
    expect(JSON.stringify(mapped)).not.toContain(RAW_MESSAGE);
  });

  it("maps sign-in HTTP 401 to the credentials sentence", () => {
    const mapped = mapSignInError({ status: 401 });
    expect(mapped.summary).toEqual(["Email or password is incorrect."]);
  });

  it("maps HTTP 500 to unavailable, not the credentials sentence", () => {
    const mapped = mapSignInError({ status: 500 });
    expect(mapped.summary).toEqual([
      "The auth service is unavailable. Try again.",
    ]);
    expect(mapped.summary).not.toContain("Email or password is incorrect.");
    expect(mapped.password).toBeUndefined();
  });

  it("maps password length codes onto the password field", () => {
    for (const code of ["PASSWORD_TOO_SHORT", "PASSWORD_TOO_LONG"]) {
      const mapped = mapSignInError({ code, status: 400 });
      expect(mapped.summary).toEqual(["Use 8 to 128 characters."]);
      expect(mapped.password).toBe("Use 8 to 128 characters.");
    }
  });

  it("maps other failures to the generic sentence without the raw message", () => {
    const mapped = mapSignInError({
      code: "SOMETHING_ELSE",
      status: 400,
    });
    expect(mapped.summary).toEqual([
      "The request was rejected. Check the fields and try again.",
    ]);
    expect(JSON.stringify(mapped)).not.toContain(RAW_MESSAGE);
  });
});

describe("mapSignUpError", () => {
  it("maps USER_ALREADY_EXISTS to the duplicate-account sentence", () => {
    const mapped = mapSignUpError({
      code: "USER_ALREADY_EXISTS",
      status: 422,
    });
    expect(mapped.summary).toEqual([
      "An account with this email already exists.",
    ]);
    expect(mapped.email).toBe("An account with this email already exists.");
  });

  it("maps HTTP 422 carrying USER_ALREADY_EXISTS the same way", () => {
    const mapped = mapSignUpError({
      code: "USER_ALREADY_EXISTS",
      status: 422,
    });
    expect(mapped.summary[0]).toBe(
      "An account with this email already exists.",
    );
  });

  it("maps password length codes onto the password field", () => {
    const mapped = mapSignUpError({ code: "PASSWORD_TOO_SHORT", status: 400 });
    expect(mapped.summary).toEqual(["Use 8 to 128 characters."]);
    expect(mapped.password).toBe("Use 8 to 128 characters.");
  });

  it("maps HTTP 500 to unavailable", () => {
    const mapped = mapSignUpError({ status: 503 });
    expect(mapped.summary).toEqual([
      "The auth service is unavailable. Try again.",
    ]);
  });
});

describe("authFormErrorFromFields", () => {
  it("lists several field failures in one summary in field order", () => {
    const mapped = authFormErrorFromFields({
      email: "Enter a valid email address.",
      password: "Use 8 to 128 characters.",
      confirmPassword: "Passwords do not match.",
    });
    expect(mapped?.summary).toEqual([
      "Enter a valid email address.",
      "Use 8 to 128 characters.",
      "Passwords do not match.",
    ]);
    expect(mapped?.email).toBe("Enter a valid email address.");
    expect(mapped?.password).toBe("Use 8 to 128 characters.");
    expect(mapped?.confirmPassword).toBe("Passwords do not match.");
  });

  it("returns null when there are no field failures", () => {
    expect(authFormErrorFromFields({})).toBeNull();
  });
});
