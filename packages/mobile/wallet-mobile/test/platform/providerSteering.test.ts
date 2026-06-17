import { describe, expect, it, vi } from "vitest"

// providerSteering imports mskPrf (constants + normalizeAaguid), which imports
// Fr at module load — stub it so the suite stays light. Mirrors mskPrf.test.ts.
vi.mock("@aztec/aztec.js/fields", () => {
  class Fr {
    static fromBufferReduce(buf: Buffer | Uint8Array): Fr {
      return new Fr()
    }
  }
  return { Fr }
})

import {
  APPLE_ICLOUD_AAGUID,
  GPM_AAGUID,
  ONEPASSWORD_AAGUID,
  SECURITY_KEY_AAGUIDS,
  ZERO_AAGUID,
} from "../../src/platform/passkey/mskPrf"
import {
  PasskeyCreateError,
  isPasskeyCreateError,
} from "../../src/platform/passkey/passkeyCreateError"
import {
  SUPPORTED_AAGUID_LABELS,
  SUPPORTED_OPTIONS,
  messageFor,
  resolveProviderName,
} from "../../src/platform/passkey/providerSteering"

const BITWARDEN = "d548826e-79b4-db40-a3d8-11116f7e8349"
const UNKNOWN = "ffffffff-ffff-ffff-ffff-ffffffffffff"

describe("resolveProviderName", () => {
  it("names a known third-party provider", () => {
    expect(resolveProviderName(BITWARDEN)).toBe("Bitwarden")
  })

  it("normalizes case + hyphenation before lookup", () => {
    // Uppercase, no hyphens — must resolve identically to the canonical form.
    expect(resolveProviderName("D548826E79B4DB40A3D811116F7E8349")).toBe("Bitwarden")
  })

  it("returns null for unknown / zeroed / absent AAGUIDs (never invents a name)", () => {
    expect(resolveProviderName(UNKNOWN)).toBeNull()
    expect(resolveProviderName(ZERO_AAGUID)).toBeNull()
    expect(resolveProviderName(undefined)).toBeNull()
    expect(resolveProviderName(null)).toBeNull()
    expect(resolveProviderName("")).toBeNull()
    // Malformed → null, not a throw (naming is best-effort).
    expect(resolveProviderName("not-an-aaguid")).toBeNull()
  })
})

describe("messageFor — unsupported-provider (SWITCH)", () => {
  it("names the provider, lists the supported options, and carries a password-manager orphan line", () => {
    const msg = messageFor(new PasskeyCreateError("unsupported-provider", { aaguid: BITWARDEN }))
    expect(msg).toContain("Bitwarden")
    expect(msg).toContain("iCloud Keychain")
    expect(msg).toContain("Google Password Manager")
    expect(msg).toContain("1Password")
    expect(msg).toContain("YubiKey 5")
    expect(msg).toContain("password manager")
    expect(msg).not.toContain("FIDO2")
  })

  it("falls back to generic copy (no invented name) for an unknown AAGUID, keeping the switch list", () => {
    const msg = messageFor(new PasskeyCreateError("unsupported-provider", { aaguid: UNKNOWN }))
    expect(msg).toContain("isn't supported yet")
    expect(msg).not.toContain(UNKNOWN) // raw AAGUID never rendered
    expect(msg).toContain("iCloud Keychain")
    expect(msg).toContain("password manager")
  })
})

describe("messageFor — unsupported-security-key (SWITCH, FIDO2 orphan)", () => {
  it("steers to YubiKey 5 + supported options and a FIDO2-tool orphan line", () => {
    const msg = messageFor(new PasskeyCreateError("unsupported-security-key", { aaguid: UNKNOWN }))
    expect(msg).toContain("YubiKey 5")
    expect(msg).toContain("iCloud Keychain")
    expect(msg).toContain("YubiKey Manager")
    expect(msg).toContain("FIDO2")
    // A hardware-key orphan can't be deleted from a password manager.
    expect(msg).not.toContain("password manager")
  })
})

describe("messageFor — no-prf / unexpected (RETRY, no switch, no orphan)", () => {
  it("no-prf is retry-oriented: no provider-switch list, no orphan line", () => {
    const msg = messageFor(new PasskeyCreateError("no-prf"))
    expect(msg.toLowerCase()).toContain("try again")
    expect(msg).not.toContain("iCloud Keychain")
    expect(msg).not.toContain("Google Password Manager")
    expect(msg).not.toContain("1Password")
    expect(msg).not.toContain("password manager")
    expect(msg).not.toContain("FIDO2")
  })

  it("unexpected is retry-oriented with the same constraints", () => {
    const msg = messageFor(new PasskeyCreateError("unexpected"))
    expect(msg.toLowerCase()).toContain("try again")
    expect(msg).not.toContain("iCloud Keychain")
    expect(msg).not.toContain("1Password")
    expect(msg).not.toContain("password manager")
  })
})

describe("messageFor — hygiene", () => {
  it("never serializes the orphan credentialId into the copy", () => {
    const msg = messageFor(
      new PasskeyCreateError("unsupported-provider", { aaguid: BITWARDEN, credentialId: "cred-123" }),
    )
    expect(msg).not.toContain("cred-123")
  })
})

describe("PasskeyCreateError — credentialId hygiene (non-enumerable)", () => {
  it("keeps credentialId readable but invisible to enumeration/serialization", () => {
    const err = new PasskeyCreateError("unsupported-provider", {
      aaguid: BITWARDEN,
      credentialId: "cred-123",
      cause: new Error("inner"),
    })
    // Readable by code...
    expect(err.credentialId).toBe("cred-123")
    // ...but a logger that walks own-enumerable props can't surface it.
    expect(Object.keys(err)).not.toContain("credentialId")
    expect(JSON.stringify(err)).not.toContain("cred-123")
    expect(Object.keys(err)).not.toContain("cause")
    // The diagnostic message carries kind + aaguid but never the credentialId.
    expect(err.message).not.toContain("cred-123")
    expect(err.message).toContain("unsupported-provider")
  })
})

describe("isPasskeyCreateError", () => {
  it("accepts a real instance", () => {
    expect(isPasskeyCreateError(new PasskeyCreateError("no-prf"))).toBe(true)
  })

  it("accepts a structurally-identical error (duplicated-module / lost-prototype edge)", () => {
    const lookalike = Object.assign(new Error("PasskeyCreateError(unexpected)"), {
      name: "PasskeyCreateError",
      kind: "unexpected",
    })
    expect(isPasskeyCreateError(lookalike)).toBe(true)
  })

  it("rejects plain errors, wrong names, and invalid kinds", () => {
    expect(isPasskeyCreateError(new Error("nope"))).toBe(false)
    expect(isPasskeyCreateError(Object.assign(new Error(), { name: "OtherError", kind: "no-prf" }))).toBe(
      false,
    )
    expect(
      isPasskeyCreateError(Object.assign(new Error(), { name: "PasskeyCreateError", kind: "bogus" })),
    ).toBe(false)
    expect(isPasskeyCreateError("a string")).toBe(false)
    expect(isPasskeyCreateError(undefined)).toBe(false)
  })
})

describe("supported-options drift guard", () => {
  it("every mskPrf accepted AAGUID has a steer label (can't drift from pickPrfSlot)", () => {
    const accepted = [
      ZERO_AAGUID,
      APPLE_ICLOUD_AAGUID,
      GPM_AAGUID,
      ONEPASSWORD_AAGUID,
      ...SECURITY_KEY_AAGUIDS,
    ]
    for (const aaguid of accepted) {
      expect(SUPPORTED_AAGUID_LABELS.has(aaguid)).toBe(true)
    }
  })

  it("the displayed options are exactly the de-duplicated accepted labels", () => {
    expect([...SUPPORTED_OPTIONS]).toEqual([
      "iCloud Keychain",
      "Google Password Manager",
      "1Password",
      "a YubiKey 5 security key",
    ])
  })

  it("the label map carries no provider pickPrfSlot would reject", () => {
    const accepted = new Set<string>([
      ZERO_AAGUID,
      APPLE_ICLOUD_AAGUID,
      GPM_AAGUID,
      ONEPASSWORD_AAGUID,
      ...SECURITY_KEY_AAGUIDS,
    ])
    for (const aaguid of SUPPORTED_AAGUID_LABELS.keys()) {
      expect(accepted.has(aaguid)).toBe(true)
    }
  })
})
