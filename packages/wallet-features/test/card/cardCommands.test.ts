import { WalletError } from "@obsidion/core/errors"
import {
  createOperations,
  createProver,
  fixed,
  memoryBackend,
  openDatabase,
  type CardClient,
  type CardConfig,
} from "@obsidion/front-core/headless"
import type { CardVault, CoSignedWithdrawal } from "@obsidion/sdk"
import { beforeEach, describe, expect, it } from "vitest"
import { createCardCommands } from "../../src/card/cardCommands"
import type { CardContext } from "../../src/card/cardContext"

/** A card's hash as the context derives it; the real derivation has its own test in the sdk. */
const hashOf = (cardId: string) => ({
  toString: () => `h(${cardId})`,
  equals: (o: unknown) => String(o) === `h(${cardId})`,
})
const cancelled = () => false

const vault = {
  instance: { address: { toString: () => "0xvault" } },
  keys: { authKeyHash: { toString: () => "0xaccount" } },
} as unknown as CardVault

/** Everything a command touches, recorded in call order. */
let log: string[]
let held: string[]
let deployed: boolean
let signed: CoSignedWithdrawal

function makeContext(): CardContext {
  const refreshed = (name: string) => ({ refresh: () => log.push(`refresh ${name}`) })
  const client = {
    registerVault: async (address: string, keys: { address: string }) => {
      log.push(`vm.register ${address} ${keys.address}`)
    },
    apply: async (input: { disclosuresAcceptedAt: string; personHash: string }) => {
      log.push(`api.apply ${input.personHash}`)
      return { status: "approved" }
    },
    issueCard: async () => (log.push("api.issue"), { cardId: "card_prov-1" }),
    registerCard: async (id: string, h: string) => (
      log.push(`api.register ${id} ${h}`), { status: "pending" }
    ),
    lock: async (id: string) => void log.push(`api.lock ${id}`),
    unlock: async (id: string) => void log.push(`api.unlock ${id}`),
    replace: async (id: string) => (log.push(`api.replace ${id}`), { cardId: "card_prov-2" }),
    cosign: async (amount: bigint) => (log.push(`cosign ${amount}`), signed),
  } as unknown as CardClient
  const tx =
    (name: string) =>
    async (...args: unknown[]) => {
      const o = args[args.length - 1] as { onTxHash(h: string): Promise<void> }
      log.push(`chain.${name}`)
      await o.onTxHash(`0x${"cd".repeat(32)}`)
      return { txHash: `0x${"cd".repeat(32)}` }
    }
  return {
    config: {} as CardConfig,
    vault,
    found: [],
    owner: {} as never,
    client,
    queries: {
      application: refreshed("application"),
      cards: refreshed("cards"),
      vault: refreshed("vault"),
      history: refreshed("history"),
      chain: refreshed("chain"),
    } as never,
    calls: {
      deploy: tx("deploy"),
      deposit: tx("deposit"),
      addCard: tx("addCard"),
      withdraw: tx("withdraw"),
      requestExit: tx("requestExit"),
      completeExit: tx("completeExit"),
      setCaps: tx("setCaps"),
      recoverOwner: tx("recoverOwner"),
      readCards: async () => held.map((h) => ({ equals: (o: unknown) => h === String(o) })),
    } as never,
    isDeployed: async () => deployed,
    hashOf: async (cardId) => hashOf(cardId) as never,
    managerKeys: async () => ({ address: "0xvault" } as never),
    readDetails: async () => ({ pan: "4111", cvv: "123", expiry: "12/29" }),
    failure: (error) => error,
  }
}

function commands() {
  const now = () => Date.now()
  const operations = createOperations({ db: openDatabase(memoryBackend()), now })
  return {
    operations,
    commands: createCardCommands({
      context: fixed("cardContext", makeContext()),
      session: { operations, page: { prover: createProver({ now }), now } },
      cancelled,
      kyc: (ctx) => ({ kyc: { proof: "test" }, personHash: ctx.vault.keys.authKeyHash.toString() }),
      now,
    }),
  }
}

beforeEach(() => {
  log = []
  held = []
  deployed = false
  signed = { amount: 5n, nonce: "7", expiry: "9", signature: "ab".repeat(64) }
})

describe("card commands", () => {
  it("deploys an undeployed Vault, then gives its keys to the Vault Manager", async () => {
    await commands().commands.setup()
    expect(log.filter((l) => !l.startsWith("refresh"))).toEqual([
      "chain.deploy",
      "vm.register 0xvault 0xvault",
    ])
  })

  it("skips the deploy when the Vault is on chain", async () => {
    deployed = true
    await commands().commands.setup()
    expect(log.filter((l) => !l.startsWith("refresh"))).toEqual(["vm.register 0xvault 0xvault"])
  })

  it("applies with the program's proof and the account's person hash", async () => {
    expect(await commands().commands.apply()).toBe("approved")
    expect(log).toContain("api.apply 0xaccount")
  })

  it("adds a new card to the Vault before it registers the card", async () => {
    const id = await commands().commands.issueCard()
    expect(id).toBe("card_prov-1")
    expect(log.filter((l) => !l.startsWith("refresh"))).toEqual([
      "api.issue",
      "chain.addCard",
      "api.register card_prov-1 h(card_prov-1)",
    ])
  })

  it("does not add a card the Vault already holds", async () => {
    held = ["h(card_prov-1)"]
    await commands().commands.registerCard("card_prov-1")
    expect(log.filter((l) => l.startsWith("chain"))).toEqual([])
    expect(log.some((l) => l.startsWith("api.register card_prov-1"))).toBe(true)
  })

  it("asks the Co-signer before it sends a withdrawal", async () => {
    await commands().commands.withdraw(5n)
    expect(log.filter((l) => !l.startsWith("refresh"))).toEqual(["cosign 5", "chain.withdraw"])
  })

  it("replaces a card, then adds the new one", async () => {
    expect(await commands().commands.replace("card_prov-1")).toBe("card_prov-2")
    expect(log.filter((l) => !l.startsWith("refresh")).slice(0, 2)).toEqual([
      "api.replace card_prov-1",
      "chain.addCard",
    ])
  })

  it("locks and unlocks through the Card API and refreshes the cards", async () => {
    const { commands: c } = commands()
    await c.lock("card_a")
    await c.unlock("card_a")
    expect(log).toEqual(["api.lock card_a", "refresh cards", "api.unlock card_a", "refresh cards"])
  })

  it("saves each transaction as an operation that settles", async () => {
    const { commands: c, operations } = commands()
    await c.fund(3n)
    const records = operations.view.get().records
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ flow: "card", state: "settled" })
    expect(records[0]?.txHash).toBe(`0x${"cd".repeat(32)}`)
  })

  it("fails the operation and rethrows when the chain call fails", async () => {
    const ctx = makeContext()
    ctx.calls.deposit = async () => {
      throw new WalletError("tx.failed")
    }
    const operations = createOperations({ db: openDatabase(memoryBackend()), now: Date.now })
    const c = createCardCommands({
      context: fixed("cardContext", ctx),
      session: { operations, page: { prover: createProver({ now: Date.now }), now: Date.now } },
      cancelled,
      kyc: () => ({ kyc: {}, personHash: "0x" }),
      now: Date.now,
    })
    await expect(c.fund(1n)).rejects.toMatchObject({ code: "tx.failed" })
    expect(operations.view.get().records.filter((r) => r.state === "settled")).toHaveLength(0)
  })
})
