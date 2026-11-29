import { beforeEach, describe, expect, it, vi } from "vitest";

const security = vi.hoisted(() => ({
  available: true,
  ensureUnlockedForSecretAccess: vi.fn(async (_options?: { interactive?: boolean }) => true),
  storeSecret: vi.fn(async (_plaintext: string, secretRef?: string) => ({ secretRef: secretRef ?? "new-ref" })),
  deleteSecret: vi.fn(async (_secretRef: string) => ({ deleted: true }))
}));

vi.mock("../core.security/service", () => ({
  getCoreSecurityService: () => (security.available ? security : null)
}));

import { storeSettingSecret } from "./store-secret";

describe("storeSettingSecret", () => {
  beforeEach(() => {
    security.available = true;
    security.ensureUnlockedForSecretAccess.mockReset().mockResolvedValue(true);
    security.storeSecret.mockClear();
    security.deleteSecret.mockReset().mockResolvedValue({ deleted: true });
  });

  it("asks to unlock the vault, then stores the value as a new secret", async () => {
    await expect(storeSettingSecret("s3cret")).resolves.toEqual({ secretRef: "new-ref" });
    expect(security.ensureUnlockedForSecretAccess).toHaveBeenCalledWith({ interactive: true });
    expect(security.storeSecret).toHaveBeenCalledWith("s3cret");
  });

  it("never deletes or overwrites an existing secret: another row may share it", async () => {
    await storeSettingSecret("again");
    expect(security.storeSecret).toHaveBeenCalledWith("again");
    expect(security.deleteSecret).not.toHaveBeenCalled();
  });

  it("stores nothing when the user leaves the vault locked", async () => {
    security.ensureUnlockedForSecretAccess.mockResolvedValue(false);
    await expect(storeSettingSecret("s3cret")).rejects.toThrow("Security vault is locked");
    expect(security.storeSecret).not.toHaveBeenCalled();
  });

  it("refuses an empty value, and says so without a vault", async () => {
    await expect(storeSettingSecret("")).rejects.toThrow("needs a value");
    security.available = false;
    await expect(storeSettingSecret("s3cret")).rejects.toThrow("vault isn't available");
    expect(security.storeSecret).not.toHaveBeenCalled();
  });
});
