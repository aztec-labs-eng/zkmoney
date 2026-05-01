import { describe, expect, it } from "vitest"
import type { UserProfile } from "../../src/profile/types"

/**
 * Structural boundary test: the UserProfile shape must not carry raw secret
 * material. If a future contributor adds a field that unintentionally
 * serializes hex secret-key-shaped data, this test catches it.
 *
 * The check is conservative — it asserts that a representative UserProfile
 * instance has no top-level key whose name or value hints at secret material.
 */
describe("UserProfile secret-material boundary", () => {
  const sample: UserProfile = {
    identity: {
      tag: "prvmoney",
      l2Address: "0x15b7a9a3d3685e053bffec6bd35dfeb4beb2616831a8e93b65c0493bcb5b4138",
      email: "pri***@zkmoney.com",
      zkPassportState: "unverified",
      xAccountState: "unlinked",
    },
    visibility: { discoverable: false },
    notifications: { enabled: false },
    security: {
      level: "low",
      passkey: { enrolled: true, needsAttention: false },
      email: { connected: true, needsAttention: false },
      biometrics: { enrolled: true, needsAttention: false },
      secretKeyBackup: { backed: false, needsAttention: true },
      signingKeyBackup: { backed: false, needsAttention: true },
    },
    referral: { enabled: true, amountLabel: "$50", perInviteLabel: "$5" },
    appInfo: { version: "1.0.0" },
  }

  // Narrowly-named raw-secret fields that must never appear in UserProfile.
  // Backup-status booleans like `secretKeyBackup.backed` are fine — they are
  // metadata, not key material.
  const FORBIDDEN_LEAF_KEYS = [
    "devKey",
    "ecdsaK256Key",
    "schnorrKey",
    "grumpkinPrivKey",
    "credentialPrivate",
    "secretKeyValue",
    "secretKeyHex",
    "privateKeyValue",
    "privateKeyHex",
    "masterSecret",
    "signKeyConfig",
  ]

  function walkLeafKeys(obj: unknown): string[] {
    if (obj === null || typeof obj !== "object") return []
    const keys: string[] = []
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      keys.push(k)
      keys.push(...walkLeafKeys(v))
    }
    return keys
  }

  it("contains no fields named after raw secret material", () => {
    const keys = walkLeafKeys(sample).map((k) => k.toLowerCase())
    for (const forbidden of FORBIDDEN_LEAF_KEYS) {
      const offenders = keys.filter((k) => k === forbidden.toLowerCase())
      expect(offenders, `forbidden leaf key '${forbidden}' found`).toHaveLength(0)
    }
  })

  it("serializes without hex strings longer than l2Address (32 bytes / 64 hex chars)", () => {
    const json = JSON.stringify(sample)
    // Strip out known-safe fields first: l2Address is an AztecAddress (32 bytes).
    const withoutAddress = json.replace(sample.identity.l2Address, "<l2addr>")
    // Any remaining long hex string would indicate leaked key material.
    const longHex = withoutAddress.match(/0x[0-9a-f]{32,}/gi)
    expect(longHex, `unexpected long hex strings in serialized profile: ${longHex?.join(", ")}`).toBeNull()
  })
})
