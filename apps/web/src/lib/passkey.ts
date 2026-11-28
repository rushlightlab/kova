import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { apiFetch } from "./api";

/**
 * Registers a WebAuthn passkey for the currently authenticated user.
 */
export async function registerPasskey(name?: string): Promise<void> {
  const trimmedName = name?.trim();
  const qs = trimmedName ? `?name=${encodeURIComponent(trimmedName)}` : "";
  const url = `/api/auth/passkey/generate-register-options${qs}`;

  const optionsJSON = await apiFetch<PublicKeyCredentialCreationOptionsJSON>(url);
  const { startRegistration, WebAuthnError } = await import("@simplewebauthn/browser");

  let credential: Awaited<ReturnType<typeof startRegistration>>;

  try {
    credential = await startRegistration({ optionsJSON });
  } catch (err) {
    if (err instanceof WebAuthnError) {
      if (err.code === "ERROR_CEREMONY_ABORTED") {
        throw new Error("Passkey registration was cancelled.");
      }

      if (err.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") {
        throw new Error("This passkey is already registered on your account.");
      }

      throw new Error(err.message);
    }

    throw err instanceof Error ? err : new Error("Passkey registration failed.");
  }

  const { clientExtensionResults, ...responseBody } = credential;
  void clientExtensionResults;

  const payload = trimmedName
    ? { response: responseBody, name: trimmedName }
    : { response: responseBody };

  await apiFetch("/api/auth/passkey/verify-registration", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/**
 * Signs in using a WebAuthn passkey registered on the account.
 */
export async function signInWithPasskey(): Promise<void> {
  const optionsJSON = await apiFetch<PublicKeyCredentialRequestOptionsJSON>(
    "/api/auth/passkey/generate-authenticate-options",
  );

  const { startAuthentication, WebAuthnError } = await import("@simplewebauthn/browser");

  let credential: Awaited<ReturnType<typeof startAuthentication>>;

  try {
    credential = await startAuthentication({ optionsJSON });
  } catch (err) {
    if (err instanceof WebAuthnError) {
      if (err.code === "ERROR_CEREMONY_ABORTED") {
        throw new Error("Passkey sign-in was cancelled.");
      }

      throw new Error(err.message);
    }

    throw err instanceof Error ? err : new Error("Passkey sign-in failed.");
  }

  const { clientExtensionResults, ...responseBody } = credential;
  void clientExtensionResults;

  await apiFetch("/api/auth/passkey/verify-authentication", {
    method: "POST",
    body: JSON.stringify({ response: responseBody }),
  });
}
