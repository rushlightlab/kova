import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const VERSION_PREFIX = "v1";

/**
 * Parses a 32-byte encryption key from 64-char hex or base64 encoding.
 */
export function parseEncryptionKey(raw: string): Buffer {
  const trimmed = raw.trim();

  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }

  const fromBase64 = Buffer.from(trimmed, "base64");

  if (fromBase64.length === 32) {
    return fromBase64;
  }

  throw new Error(
    "Encryption key must be exactly 32 bytes (64 hex chars or 44-char base64). Generate one with: openssl rand -hex 32",
  );
}

export interface DecryptResult {
  plaintext: string;
  usedPreviousKey: boolean;
}

export interface SecretCrypto {
  encrypt: (plaintext: string) => string;
  decrypt: (ciphertext: string) => DecryptResult;
  hasPreviousKey: boolean;
}

export function createSecretCrypto(primaryKeyRaw: string, previousKeyRaw?: string): SecretCrypto {
  const primaryKey = parseEncryptionKey(primaryKeyRaw);
  const previousKey = previousKeyRaw ? parseEncryptionKey(previousKeyRaw) : null;

  function encryptWithKey(plaintext: string, key: Buffer): string {
    const iv = randomBytes(IV_LENGTH);

    const cipher = createCipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH,
    });

    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();

    return `${VERSION_PREFIX}:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
  }

  function decryptWithKey(payload: string, key: Buffer): string {
    const parts = payload.split(":");

    if (parts.length !== 4 || parts[0] !== VERSION_PREFIX) {
      throw new Error("Malformed encrypted secret format");
    }

    const iv = Buffer.from(parts[1]!, "base64url");
    const tag = Buffer.from(parts[2]!, "base64url");
    const data = Buffer.from(parts[3]!, "base64url");

    if (iv.length !== IV_LENGTH || tag.length !== AUTH_TAG_LENGTH) {
      throw new Error("Invalid IV or auth tag length");
    }

    const decipher = createDecipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH,
    });

    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);

    return decrypted.toString("utf8");
  }

  return {
    hasPreviousKey: previousKey !== null,
    encrypt(plaintext: string): string {
      return encryptWithKey(plaintext, primaryKey);
    },
    decrypt(ciphertext: string): DecryptResult {
      try {
        return {
          plaintext: decryptWithKey(ciphertext, primaryKey),
          usedPreviousKey: false,
        };
      } catch (primaryErr) {
        if (!previousKey) {
          throw new Error("Failed to decrypt secret with KOVA_ENCRYPTION_KEY", {
            cause: primaryErr,
          });
        }

        try {
          return {
            plaintext: decryptWithKey(ciphertext, previousKey),
            usedPreviousKey: true,
          };
        } catch (prevErr) {
          throw new Error(
            "Failed to decrypt secret with both KOVA_ENCRYPTION_KEY and KOVA_ENCRYPTION_KEY_PREVIOUS",
            { cause: prevErr },
          );
        }
      }
    },
  };
}

/**
 * Masks an S3 key for safe display in the UI (e.g. `••••1234`).
 */
export function maskSecret(value: string): string {
  if (!value) return "••••";

  if (value.length <= 4) return "••••";

  return `••••${value.slice(-4)}`;
}
