import { z } from "zod";

export const PASSWORD_MIN_LENGTH = 12;

export interface PasswordCheckResult {
  minLength: boolean;
  hasUppercase: boolean;
  hasLowercase: boolean;
  hasNumber: boolean;
  hasSymbol: boolean;
  noLeadingTrailingSpaces: boolean;
  valid: boolean;
  /** 0..4 strength meter */
  score: 0 | 1 | 2 | 3 | 4;
}

function toPasswordScore(raw: number): 0 | 1 | 2 | 3 | 4 {
  if (raw <= 0) return 0;

  if (raw === 1) return 1;

  if (raw === 2) return 2;

  if (raw === 3) return 3;

  return 4;
}

export function evaluatePassword(password: string): PasswordCheckResult {
  const minLength = password.length >= PASSWORD_MIN_LENGTH;
  const hasUppercase = /[A-Z]/.test(password);
  const hasLowercase = /[a-z]/.test(password);
  const hasNumber = /\d/.test(password);
  const hasSymbol = /[^A-Za-z0-9\s]/.test(password);
  const noLeadingTrailingSpaces = password.length > 0 && password === password.trim();

  const valid =
    minLength && hasUppercase && hasLowercase && hasNumber && hasSymbol && noLeadingTrailingSpaces;

  let score = 0;

  if (password.length >= 8) score++;

  if (minLength) score++;
  const classes = [hasUppercase, hasLowercase, hasNumber, hasSymbol].filter(Boolean).length;

  if (classes >= 3) score++;

  if (classes === 4 && password.length >= 16) score++;
  else if (valid) score = Math.max(score, 3);

  return {
    minLength,
    hasUppercase,
    hasLowercase,
    hasNumber,
    hasSymbol,
    noLeadingTrailingSpaces,
    valid,
    score: toPasswordScore(score),
  };
}

export const strongPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(128, "Password must be at most 128 characters")
  .refine((v) => v === v.trim(), {
    message: "Password cannot start or end with spaces",
  })
  .refine((v) => /[A-Z]/.test(v), {
    message: "Password must include at least one uppercase letter",
  })
  .refine((v) => /[a-z]/.test(v), {
    message: "Password must include at least one lowercase letter",
  })
  .refine((v) => /\d/.test(v), {
    message: "Password must include at least one number",
  })
  .refine((v) => /[^A-Za-z0-9\s]/.test(v), {
    message: "Password must include at least one symbol",
  });
