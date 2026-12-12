// @vitest-environment node
import { webcrypto } from "node:crypto"
import { describe, expect, it, vi } from "vitest"

import type { CardOverview, CardService } from "@obsidion/front-core/headless"
import { CardFlowError, CardServiceError, PartialWithdrawal } from "@obsidion/front-core/headless"
import {
  cardTransition,
  failureOf,
  initialCardState,
  openCardScreenFlow,
} from "../../../src/flows/card/cardScreenFlow"
import type { CardKit } from "../../../src/flows/card/cardKit"

const card = {
  id: "card-1",
  providerCardId: "prov-1",
  status: "active" as const,
  last4: "4242",
  vault: "0xv",
  locked: false,
  providerFrozen: false,
  replaced: false,
}
const overview: CardOverview = {
  account: "0xa",
  application: { status: "approved" },
  cards: [card],
  vault: {
    address: "0xv",
    available: "500",
    cardCredit: "0",
    spendPower: "500",
    depositsFinal: "500",
    heldForOpenPurchases: "0",
    caps: { perPurchase: "100000", perDay: "250000" },
  },
  shortfall: { unpaid: "0" },
  holds: [],
  transactions: [],
  declines: [],
}

function fakeKit(
  overrides: {
    flows?: Record<string, unknown>
    service?: Partial<CardService>
    providerPublicKey?: string
  } = {},
) {
  const calls: unknown[][] = []
  const flows = {
    findVaults: async () => ({ vaults: [{ index: 3, address: "0x3" }], next: 4 }),
    setUpCard: async (i: number, application: unknown) => (
      calls.push(["setUp", i, application]), { vault: "0xv", cardId: "card-1", verified: true }
    ),
    fund: async (i: number, c: bigint) => (calls.push(["fund", i, c]), { txHash: "0x1" }),
    withdraw: async (i: number, c: bigint) => (
      calls.push(["withdraw", i, c]), { txHashes: ["0x1"] }
    ),
    requestExit: async (i: number, c: bigint) => (
      calls.push(["requestExit", i, c]), { txHash: "0x2", payableAt: 99 }
    ),
    completeExit: async (i: number, c: bigint) => (
      calls.push(["completeExit", i, c]), { txHashes: [] }
    ),
    recoverVault: async () => ({ txHash: "0x3", appliesAt: 77 }),
    registerAgain: async (...args: unknown[]) => (
      calls.push(["registerAgain", ...args]), { vault: "0xv", verified: true }
    ),
    ...overrides.flows,
  }
  const service = {
    overview: async () => overview,
    lock: async (id: string) => void calls.push(["lock", id]),
    unlock: async (id: string) => void calls.push(["unlock", id]),
    ...overrides.service,
  } as unknown as CardService
  const kit: CardKit = {
    service,
    providerPublicKey: overrides.providerPublicKey ?? "pem",
    flowsFor: () => flows as never,
    operate: (_summary, run) => run(flows as never, { operationId: "op" } as never),
  }
  return { kit, calls }
}

const started = (kit: CardKit) => {
  const flow = openCardScreenFlow({ open: async () => kit })
  return flow
}

describe("card screen state", () => {
  it("sets busy on a start, clears the old failure, and drops busy when it ends", () => {
    const failed = cardTransition(initialCardState, { type: "failed", failure: { code: "x" } })
    const busy = cardTransition(failed, { type: "started", action: "fund" })
    expect(busy).toMatchObject({ busy: "fund", failure: undefined })
    expect(cardTransition(busy, { type: "ended" }).busy).toBeUndefined()
  })

  it("keeps the card details only until they are hidden", () => {
    const shown = cardTransition(initialCardState, {
      type: "details",
      details: { pan: "1", cvc: "2" },
    })
    expect(shown.details?.pan).toBe("1")
    expect(cardTransition(shown, { type: "details", details: undefined }).details).toBeUndefined()
  })
})

describe("failure codes", () => {
  it("maps each error class to its code", () => {
    expect(failureOf(new CardFlowError("exit_not_ready", "w")).code).toBe("exit_not_ready")
    expect(failureOf(new CardServiceError("conflict", 409, "profile_mismatch", "m"))).toEqual({
      code: "conflict",
      detail: "profile_mismatch",
    })
    expect(failureOf(new PartialWithdrawal(new Error("x"), 100n, ["0x1"]))).toMatchObject({
      code: "partial_withdrawal",
      doneCents: "100",
    })
    expect(failureOf(new Error("boom"))).toEqual({ code: "unknown", detail: "boom" })
  })
})

describe("card screen flow", () => {
  it("loads the first Vault's index and the overview at start", async () => {
    const { kit } = fakeKit()
    const flow = started(kit)
    await flow.refresh()
    expect(flow.state.get()).toMatchObject({ vaultIndex: 3, overview, busy: undefined })
  })

  it("runs each money command on the Vault index it found", async () => {
    const { kit, calls } = fakeKit()
    const flow = started(kit)
    await flow.refresh()
    await flow.fund(1000n)
    await flow.withdraw(200n)
    await flow.requestExit(300n)
    expect(flow.state.get().exit).toEqual({ cents: "300", payableAt: 99 })
    await flow.completeExit(300n)
    expect(flow.state.get().exit).toBeUndefined()
    expect(calls).toEqual([
      ["fund", 3, 1000n],
      ["withdraw", 3, 200n],
      ["requestExit", 3, 300n],
      ["completeExit", 3, 300n],
    ])
  })

  it("sets up the card on index 0 for a fresh account", async () => {
    const { kit, calls } = fakeKit({ flows: { findVaults: async () => ({ vaults: [], next: 0 }) } })
    const flow = started(kit)
    await flow.refresh()
    await flow.setUp({ firstName: "Ada" })
    expect(calls).toEqual([["setUp", 0, { firstName: "Ada" }]])
  })

  it("shows a failure and frees the screen", async () => {
    const { kit } = fakeKit({
      flows: {
        fund: async () =>
          Promise.reject(new CardServiceError("unavailable", 503, undefined, "down")),
      },
    })
    const flow = started(kit)
    await flow.refresh()
    await flow.fund(5n)
    expect(flow.state.get()).toMatchObject({ busy: undefined, failure: { code: "unavailable" } })
  })

  it("ignores a command while another one runs", async () => {
    let release!: () => void
    const { kit, calls } = fakeKit({
      flows: {
        fund: () => new Promise<{ txHash: string }>((r) => (release = () => r({ txHash: "0x" }))),
      },
    })
    const flow = started(kit)
    await flow.refresh()
    const first = flow.fund(1n)
    await vi.waitFor(() => expect(flow.state.get().busy).toBe("fund"))
    await flow.withdraw(1n)
    release()
    await first
    expect(calls).toEqual([])
  })

  it("locks and unlocks the current card at the Card API", async () => {
    const { kit, calls } = fakeKit()
    const flow = started(kit)
    await flow.refresh()
    await flow.lock(true)
    await flow.lock(false)
    expect(calls).toEqual([
      ["lock", overview.cards[0]!.id],
      ["unlock", overview.cards[0]!.id],
    ])
  })

  it("fails to lock when there is no card", async () => {
    const { kit } = fakeKit({
      service: { overview: async () => ({ ...overview, cards: [] }) },
    })
    const flow = started(kit)
    await flow.refresh()
    await flow.lock(true)
    expect(flow.state.get().failure?.code).toBe("no_card")
  })

  it("keeps the recovery date, and registers again with the Card API's profile", async () => {
    const withProfile: CardOverview = {
      ...overview,
      vault: {
        ...overview.vault!,
        profile: { perTxnCents: "1", perDayCents: "2", cards: ["card-1"] },
      },
    }
    const { kit, calls } = fakeKit({ service: { overview: async () => withProfile } })
    const flow = started(kit)
    await flow.refresh()
    await flow.recover()
    expect(flow.state.get().recoveryAppliesAt).toBe(77)
    await flow.registerAgain()
    expect(calls).toContainEqual([
      "registerAgain",
      3,
      card.id,
      { perTxnCents: 100000n, perDayCents: 250000n, cards: [card.providerCardId] },
    ])
  })

  it("shows the card number that only this browser can decrypt", async () => {
    const subtle = webcrypto.subtle
    const pair = await subtle.generateKey(
      {
        name: "RSA-OAEP",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-512",
      },
      true,
      ["encrypt", "decrypt"],
    )
    const pem = `-----BEGIN PUBLIC KEY-----\n${Buffer.from(
      await subtle.exportKey("spki", pair.publicKey),
    ).toString("base64")}\n-----END PUBLIC KEY-----`
    // The provider, as the Card API forwards to it.
    const secrets = async (_id: string, sessionId: string) => {
      const keyText = Buffer.from(
        await subtle.decrypt(
          { name: "RSA-OAEP" },
          pair.privateKey,
          Buffer.from(sessionId, "base64"),
        ),
      ).toString("utf8")
      const aes = await subtle.importKey(
        "raw",
        Buffer.from(keyText, "base64"),
        { name: "AES-GCM" },
        false,
        ["encrypt"],
      )
      const seal = async (text: string) => {
        const iv = webcrypto.getRandomValues(new Uint8Array(12))
        const data = await subtle.encrypt(
          { name: "AES-GCM", iv, tagLength: 128 },
          aes,
          new TextEncoder().encode(text),
        )
        return {
          iv: Buffer.from(iv).toString("base64"),
          data: Buffer.from(data).toString("base64"),
        }
      }
      return { encryptedPan: await seal("4111111111111111"), encryptedCvc: await seal("737") }
    }
    const { kit } = fakeKit({ service: { secrets }, providerPublicKey: pem })
    const flow = started(kit)
    await flow.refresh()
    await flow.showDetails()
    expect(flow.state.get().details).toEqual({ pan: "4111111111111111", cvc: "737" })
    flow.hideDetails()
    expect(flow.state.get().details).toBeUndefined()
  })
})
