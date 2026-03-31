import { IS_TEST_ACCOUNT, ENS_GATEWAY_URL } from "@/config"
import { TagService } from "@obsidion/front-core"

interface TestContact {
  name: string
  tag: string
  l2Address: string
}

// Hardcoded test addresses derived from Fr.ZERO and Fr.ONE
// These are the Aztec L2 addresses for test accounts
const TEST_CONTACTS: TestContact[] = [
  {
    name: "Maria Teixeira",
    tag: "maria",
    l2Address: "0x15b7a9a3d3685e053bffec6bd35dfeb4beb2616831a8e93b65c0493bcb5b4138",
  },
  {
    name: "Theo",
    tag: "theo",
    l2Address: "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12",
  },
]

/**
 * Seed test tags on the ens-gateway server.
 * Silently ignores 409 (already registered) errors.
 * Only runs when IS_TEST_ACCOUNT is true.
 */
export async function seedTestTags(): Promise<TestContact[]> {
  if (!IS_TEST_ACCOUNT) return []

  const tagService = new TagService(ENS_GATEWAY_URL)

  for (const contact of TEST_CONTACTS) {
    try {
      // In test mode, the server has IS_TEST_MODE=true which skips signature verification
      // So we can pass dummy signature and pubkey
      await tagService.registerTag(
        contact.tag,
        contact.l2Address,
        "0x" + "00".repeat(64), // dummy grumpkin pubkey
        "0x" + "00".repeat(64), // dummy signature
      )
    } catch (err) {
      // Ignore 409 "already registered" errors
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
