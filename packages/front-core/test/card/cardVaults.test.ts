/**
 * The vault port's setup over a fake vault service: it reads the key store first, deploys the
 * account's vault once, adds the card once, registers the link with sealed keys, and shows the
 * vault as set only after the registration answered.
 */
import { describe, expect, it } from "vitest"
import type { CardVault } from "@zkmoney-card/wallet"
import { createCardVaults } from "../../src/card/vault/cardVaults"
import type { CardVaultService } from "../../src/card/vault/cardVaultService"
import type { CardholderService, VaultLink } from "../../src/card/cardholderService"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"

const VAULT = `0x${"ab".repeat(32)}`
const SEALED = { kmsKeyId: "local:k", wrappedDataKey: "AQ==", nonce: "AQ==", ciphertext: "AQ==" }

function world(options: { registerFails?: number } = {}) {
  const steps: string[] = []
  const vault = { instance: { address: { toString: () => VAULT } } } as unknown as CardVault
  let deployed = false
  const cards = new Set<string>()
  let failures = options.registerFails ?? 0
  const service = {
    vault: async () => vault,
    isDeployed: async () => deployed,
    deploy: async () => {
      steps.push("deploy")
      deployed = true
      return { txHash: "0x1" }
    },
    hasCard: async (_: CardVault, cardId: string) => cards.has(cardId),
    addCard: async (_: CardVault, cardId: string) => {
      steps.push(`add ${cardId}`)
      cards.add(cardId)
      return { txHash: "0x2" }
    },
    seal: async (_: CardVault, pem: string) => {
      steps.push(`seal ${pem}`)
      return SEALED
    },
    balances: async () => ({ available: 5n, held: 1n, cardCredit: 2n, unusedRefunds: 2n }),
  } as unknown as CardVaultService
  const links: VaultLink[] = []
  const cardholder = {
    registerVault: async (link: VaultLink) => {
      steps.push("register")
      if (failures-- > 0) throw new Error("no answer")
      links.push(link)
    },
  } as unknown as CardholderService
  const vaults = createCardVaults({
    service,
    cardholder: async () => cardholder,
    keyStorePem: async () => {
      steps.push("l2")
      return "PEM"
    },
    db: openDatabase(memoryBackend()),
  })
  return { vaults, steps, links }
}

describe("createCardVaults", () => {
  it("deploys, adds the card and registers it with sealed keys, then reads the vault", async () => {
    const { vaults, steps, links } = world()
    expect(await vaults.read("rain:1")).toEqual({ set: false })
    await vaults.setUp("rain:1")
    expect(steps).toEqual(["l2", "deploy", "add rain:1", "seal PEM", "register"])
    expect(links).toEqual([{ vault: VAULT, cardId: "rain:1", sealed: SEALED }])
    expect(await vaults.read("rain:1")).toEqual({
      set: true,
      available: 5n,
      held: 1n,
      cardCredit: 2n,
    })
  })

  it("adds a second card to the same vault without a second deployment", async () => {
    const { vaults, steps } = world()
    await vaults.setUp("rain:1")
    steps.length = 0
    await vaults.setUp("rain:2")
    expect(steps).toEqual(["l2", "add rain:2", "seal PEM", "register"])
  })

  it("shows no vault while a registration has not answered, and a retry only registers", async () => {
    const { vaults, steps } = world({ registerFails: 1 })
    await expect(vaults.setUp("rain:1")).rejects.toThrow(/no answer/)
    expect(await vaults.read("rain:1")).toEqual({ set: false })
    steps.length = 0
    await vaults.setUp("rain:1")
    expect(steps).toEqual(["l2", "seal PEM", "register"])
    expect((await vaults.read("rain:1")).set).toBe(true)
  })
})
