import type { SecretRefValue } from "@queryeer/api/security/Security";
import { getCoreSecurityService } from "../core.security/service";

/**
 * `context.settings.storeSecret`: stores `plaintext` in the vault as a new secret, asking the user to unlock it first
 * when it is locked, and returns the reference a password setting holds. The reference is always new, so a
 * `PasswordFieldInput` showing the setting's previous one picks it up. A secret it supersedes isn't deleted: another
 * row may share it, and the setting still points at it until it is saved.
 */
export async function storeSettingSecret(plaintext: string): Promise<SecretRefValue> {
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new Error("settings.storeSecret needs a value; leave the setting empty instead of storing an empty secret");
  }
  const security = getCoreSecurityService();
  if (!security) {
    throw new Error("Secrets can't be stored: the vault isn't available");
  }
  if (!(await security.ensureUnlockedForSecretAccess({ interactive: true }))) {
    throw new Error("Security vault is locked");
  }
  const stored = await security.storeSecret(plaintext);
  return { secretRef: stored.secretRef };
}
