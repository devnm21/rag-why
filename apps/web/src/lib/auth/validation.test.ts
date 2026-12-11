import { describe, expect, it } from "vitest";
import {
  isValidEmailAddress,
  passwordLengthError,
  validateSignInFields,
  validateSignUpFields,
} from "./validation";

describe("passwordLengthError", () => {
  it("rejects 7 characters", () => {
    expect(passwordLengthError("1234567")).toBe("Use 8 to 128 characters.");
  });

  it("accepts 8 characters", () => {
    expect(passwordLengthError("12345678")).toBeUndefined();
  });

  it("accepts 128 characters", () => {
    expect(passwordLengthError("a".repeat(128))).toBeUndefined();
  });

  it("rejects 129 characters", () => {
    expect(passwordLengthError("a".repeat(129))).toBe(
      "Use 8 to 128 characters.",
    );
  });
});

describe("validateSignUpFields confirm password", () => {
  it("reports a mismatch", () => {
    const errors = validateSignUpFields(
      "owner@example.com",
      "password123",
      "password124",
    );
    expect(errors.confirmPassword).toBe("Passwords do not match.");
  });

  it("accepts matching passwords", () => {
    const errors = validateSignUpFields(
      "owner@example.com",
      "password123",
      "password123",
    );
    expect(errors).toEqual({});
  });

  it("reports email, password, and confirm failures together", () => {
    const errors = validateSignUpFields("not-an-email", "short", "shorter");
    expect(errors.email).toBe("Enter a valid email address.");
    expect(errors.password).toBe("Use 8 to 128 characters.");
    expect(errors.confirmPassword).toBe("Passwords do not match.");
  });
});

describe("validateSignInFields", () => {
  it("accepts a valid email and password", () => {
    expect(validateSignInFields("owner@example.com", "password123")).toEqual(
      {},
    );
  });
});

describe("isValidEmailAddress", () => {
  it.each([
    "",
    "plainaddress",
    "owner@example",
    "owner@@example.com",
    "@example.com",
    "owner@",
    "owner@.com",
    "owner@example.",
    "own er@example.com",
  ])("rejects %j", (email) => {
    expect(isValidEmailAddress(email)).toBe(false);
  });

  it.each(["owner@example.com", "a@b.co", "first.last@sub.example.org"])(
    "accepts %j",
    (email) => {
      expect(isValidEmailAddress(email)).toBe(true);
    },
  );
});
