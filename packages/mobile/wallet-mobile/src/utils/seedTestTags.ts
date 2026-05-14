import { IS_TEST_ACCOUNT, ENS_GATEWAY_URL } from "@/config"
import { TagService } from "@obsidion/front-core"
import { Fr } from "@aztec/foundation/curves/bn254"
import { deriveXmtpSigner } from "@obsidion/sdk"
import { signTagRegistration } from "./tagAuth"

interface TestContact {
  name: string
  tag: string
  l2Address: string
  secretKey: Fr
}

// Fixed secret keys for deterministic test accounts
const TEST_CONTACTS: TestContact[] = [
  {
    name: "Maria Teixeira",
    tag: "maria",
    l2Address: "0x15b7a9a3d3685e053bffec6bd35dfeb4beb2616831a8e93b65c0493bcb5b4138",
    secretKey: new Fr(0x4d41524941n), // "MARIA"
  },
  {
    name: "Theo",
    tag: "theo",
    l2Address: "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12",
    secretKey: new Fr(0x5448454fn), // "THEO"
  },
]

/**
 * Seed test tags on the ens-gateway server with real Schnorr signatures.
 * Silently ignores 409 (already registered) errors.
 * Only runs when IS_TEST_ACCOUNT is true.
 */
export async function seedTestTags(rollupId: string): Promise<TestContact[]> {
  if (!IS_TEST_ACCOUNT) return []

  const tagService = new TagService(ENS_GATEWAY_URL)

  for (const contact of TEST_CONTACTS) {
    try {
      // Dummy-but-deterministic xmtp address so the seeded tag record
      // matches the new /register-tag contract. Real accounts derive the
      // xmtp address from the Aztec secret + live XMTP inbox; these seeds
      // don't participate in XMTP messaging, so we just use the derivation
      // output with no inbox registration.
      const xmtpSigner = deriveXmtpSigner(contact.secretKey.toBigInt())
      const { signature, taggingPubKey } = await signTagRegistration(
        contact.secretKey,
        contact.tag,
        contact.l2Address,
        xmtpSigner.address,
      )
      await tagService.registerTag(
        contact.tag,
        contact.l2Address,
        taggingPubKey,
        rollupId,
        signature,
        xmtpSigner.address,
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : ""
      if (!msg.includes("409") && !msg.includes("already")) {
        console.warn(`[seedTestTags] Failed to seed ${contact.tag}:`, msg)
      }
    }
  }

  return TEST_CONTACTS
}

export { TEST_CONTACTS }
export type { TestContact }
