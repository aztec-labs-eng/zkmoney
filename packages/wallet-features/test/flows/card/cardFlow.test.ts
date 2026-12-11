import { describe, expect, it } from "vitest"
import type { CardTransaction, CardView } from "@obsidion/front-core/headless"
import type { VaultAccess, VaultCard, VaultCosigner, VaultHost, VaultPolicy } from "@obsidion/sdk"
import { openCardFlow, type CardFlowDeps, type CardGateway } from "../../../src/flows/card/cardFlow"

const U = 10_000_000_000_000_000n
const policy = (locked = false): VaultPolicy => ({
  version: 0,
  effectiveFrom: 0n,
  txnCap: 100n,
  dayCap: 200n,
  locked,
  registry: "0xreg",
})

function fakeVault(address: string, log: string[]) {
  const cards: VaultCard[] = []
  let locked = false
  let pending = 0n
  const vault: VaultAccess = {
    address,
    addCard: async (index, key) => {
      log.push(`add_card:${index}`)
      cards.push({ index, card: key, effectiveFrom: 0n })
    },
    setLock: async (l) => {
      log.push(`set_policy:${l}`)
      locked = l
    },
    withdrawCosigned: async (w) => void log.push(`withdraw_cosigned:${w.amountCents}`),
    requestWithdrawal: async (id, cents) => {
      log.push(`request_withdrawal:${id}:${cents}`)
      pending += cents
    },
    fund: async (cents) => void log.push(`fund:${cents}`),
    policy: async () => policy(locked),
    newestPolicy: async () => policy(locked),
    card: async (i) => cards[i],
    cards: async () => [...cards],
    amounts: async () => ({ cardCredit: 50n, shortfall: 0n, repaid: 0n }),
    pendingWithdrawals: async () => pending,
    balances: async () => ({ final: 1000n * U, latest: 1200n * U }),
  }
  return vault
}

function setup(
  opts: { application?: string | "none"; cards?: CardView[]; deployed?: number } = {},
) {
  const log: string[] = []
  let cards = opts.cards ?? []
  let deployed = opts.deployed ?? 0
  const vaults = new Map<number, VaultAccess>()
  const addressOf = (secret: bigint) => `0xvault${secret}`
  const txns: CardTransaction[] = [
    { id: "p", spend: { amount: 100, currency: "USD", status: "pending" } },
    { id: "s", spend: { amount: 300, currency: "USD", status: "completed" } },
  ]
  const gateway: CardGateway = {
    challenge: async () => ({ challenge: "ch" }),
    openSession: async () => {
      log.push("session")
      if (opts.application === "none")
        throw Object.assign(new Error("no application"), { status: 404 })
    },
    apply: async (a) => {
      log.push(`apply:${Object.keys(a).sort().join(",")}`)
      opts.application = "pending"
      return { userId: "u", status: "pending" }
    },
    applicationStatus: async () => opts.application ?? "approved",
    issue: async () => {
      log.push("issue")
      cards = [
        {
          cardId: "c1",
          status: "issued",
          last4: null,
          vault: null,
          providerCardId: "rain-1",
          locks: [],
          keysLoaded: false,
        },
      ]
      return cards[0] as CardView
    },
    cards: async () => cards,
    registerVault: async (cardId, vault) => {
      log.push(`register:${cardId}:${vault}`)
      cards = cards.map((c) => (c.cardId === cardId ? { ...c, vault, keysLoaded: true } : c))
      return { ok: true }
    },
    transactions: async () => txns,
    lock: async () => {
      log.push("gw_lock")
      return { locked: true }
    },
    unlock: async () => {
      log.push("gw_unlock")
      return { locked: false }
    },
    replace: async () => {
      log.push("replace")
      const next: CardView = {
        cardId: "c2",
        status: "issued",
        last4: null,
        vault: cards[0]?.vault ?? null,
        providerCardId: "rain-2",
        locks: [],
        keysLoaded: true,
      }
      cards = [...cards.map((c) => ({ ...c, status: "cancelled" as const })), next]
      return next
    },
    revealSession: async () => ({}),
    cosign: async (_v, amount) =>
      amount > 500n * U
        ? { ok: false, maxAmount: (500n * U).toString(), reason: "over_withdrawable" }
        : { ok: true, nonce: "7", expiry: "9", signature: "ab" },
  }
  const host: VaultHost = {
    isDeployed: async (secret) =>
      [...vaults.keys()].some((i) => addressOf(BigInt(i + 1)) === addressOf(secret)),
    deploy: async (secret) => {
      log.push(`deploy:${secret}`)
      deployed++
      const index = Number(secret) - 1
      vaults.set(index, fakeVault(addressOf(secret), log))
      return addressOf(secret)
    },
    open: async (secret) => {
      const index = Number(secret) - 1
      const found = vaults.get(index)
      if (!found) throw new Error("not deployed")
      return found
    },
    cosignerEntry: async (): Promise<VaultCosigner> => ({ keyX: 1n, keyY: 2n, expiresAt: 3n }),
  }
  for (let i = 0; i < deployed; i++) vaults.set(i, fakeVault(addressOf(BigInt(i + 1)), log))
  const deps: CardFlowDeps = {
    gateway,
    vaults: host,
    oxideAccount: "0xacc",
    keys: {
      cardAuthPublicKey: "ff",
      signChallenge: (c) => `sig-${c}`,
      vaultSecret: (i) => ({ secretKey: BigInt(i + 1), salt: BigInt(i + 1) }),
      cardKeyOf: async (id) => BigInt(id.charCodeAt(id.length - 1)),
    },
    bindWithPasskey: async () => ({ authenticatorData: "a", clientDataJSON: "c", signature: "s" }),
    identityProof: async () => "proof",
    sealEnvelope: async () => ({ kmsKeyId: "k", wrappedKey: "w", nonce: "n", ciphertext: "x" }),
    now: () => new Date(0),
    newRequestId: () => 42n,
  }
  return { flow: openCardFlow(deps), log, cardsOf: () => cards }
}

describe("card flow", () => {
  it("asks for an application when the account has none", async () => {
    const { flow } = setup({ application: "none" })
    await flow.start()
    expect(flow.state.get().step).toBe("apply")
  })

  it("applies with the passkey binding, then shows the application in review", async () => {
    const { flow, log } = setup({ application: "none" })
    await flow.start()
    await flow.apply({ fields: { firstName: "Ada" }, termsVersion: "2026-12" })
    expect(log).toContain(
      "apply:acceptedTermsAt,cardAuthPubkey,challenge,challengeSignature,fields,identityProof,oxideAccount,passkey,termsVersion",
    )
    expect(flow.state.get()).toEqual({ step: "review", status: "pending" })
  })

  it("shows a declined application", async () => {
    const { flow } = setup({ application: "denied" })
    await flow.start()
    expect(flow.state.get()).toEqual({ step: "declined", status: "denied" })
  })

  it("issues the card, sets up the Vault in order and opens the home screen", async () => {
    const { flow, log } = setup()
    await flow.start()
    expect(flow.state.get().step).toBe("approved")
    await flow.issueCard()
    expect(log.filter((l) => !l.startsWith("session"))).toEqual([
      "issue",
      "deploy:1",
      "add_card:0",
      "register:c1:0xvault1",
    ])
    const s = flow.state.get()
    expect(s.step).toBe("home")
  })

  it("shows the three figures with pending and settled history", async () => {
    const { flow } = setup()
    await flow.start()
    await flow.issueCard()
    const s = flow.state.get()
    if (s.step !== "home") throw new Error("not home")
    // final 1000, less pending authorization 1 (100 cents = 1 token unit group)
    expect(s.home.figures.withdrawable).toBe(1000n * U - 100n * U)
    expect(s.home.figures.cardCredit).toBe(50n * U)
    expect(s.home.pendingTransactions.map((t) => t.id)).toEqual(["p"])
    expect(s.home.settledTransactions.map((t) => t.id)).toEqual(["s"])
  })

  it("reuses a deployed Vault that has no card, after a setup that stopped", async () => {
    const { flow, log } = setup({ deployed: 1 })
    await flow.start()
    await flow.issueCard()
    expect(log.some((l) => l.startsWith("deploy"))).toBe(false)
    expect(log).toContain("add_card:0")
  })

  it("locks at the provider and on chain, and unlocks both", async () => {
    const { flow, log } = setup()
    await flow.start()
    await flow.issueCard()
    await flow.lock()
    expect(log.slice(-2)).toEqual(["gw_lock", "set_policy:true"])
    let s = flow.state.get()
    expect(s.step === "home" && s.home.locked).toBe(true)
    await flow.unlock()
    s = flow.state.get()
    expect(s.step === "home" && s.home.locked).toBe(false)
  })

  it("withdraws with a co-signature and shows the most allowed on a refusal", async () => {
    const { flow, log } = setup()
    await flow.start()
    await flow.issueCard()
    await flow.withdraw(100n)
    expect(log).toContain("withdraw_cosigned:100")
    await flow.withdraw(900n)
    const s = flow.state.get()
    expect(s.step === "home" && s.notice).toEqual({
      code: "withdraw-refused",
      maxCents: 500n,
      reason: "over_withdrawable",
    })
  })

  it("requests an independent withdrawal and shows it as pending", async () => {
    const { flow, log } = setup()
    await flow.start()
    await flow.issueCard()
    await flow.requestWithdrawal(250n)
    expect(log).toContain("request_withdrawal:42:250")
    const s = flow.state.get()
    expect(s.step === "home" && s.home.pendingWithdrawalCents).toBe(250n)
  })

  it("replaces the card on the same Vault", async () => {
    const { flow, log } = setup()
    await flow.start()
    await flow.issueCard()
    await flow.replace()
    expect(log).toContain("add_card:1")
    expect(log.at(-1)).toBe("register:c2:0xvault1")
    const s = flow.state.get()
    expect(s.step === "home" && s.home.card.cardId).toBe("c2")
    expect(s.step === "home" && s.home.earlierCards.map((c) => c.cardId)).toEqual(["c1"])
  })

  it("funds the Vault", async () => {
    const { flow, log } = setup()
    await flow.start()
    await flow.issueCard()
    await flow.fund(500n)
    expect(log).toContain("fund:500")
  })

  it("scans Vault indexes until one is not deployed (recovery)", async () => {
    const { flow } = setup({ deployed: 3 })
    expect(await flow.recover()).toEqual([0, 1, 2])
  })

  it("reports a failure with the step that failed", async () => {
    const { flow } = setup({
      application: "approved",
      cards: [
        {
          cardId: "c",
          status: "active",
          last4: "1",
          vault: "0xother",
          locks: [],
          keysLoaded: true,
        },
      ],
    })
    await flow.start()
    const s = flow.state.get()
    expect(s.step).toBe("failed")
  })
})
