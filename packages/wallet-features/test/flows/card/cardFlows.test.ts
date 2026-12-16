import { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import {
  CardApiClient,
  bindFieldOf,
  cardBindMessage,
  type BindProof,
} from "@obsidion/front-core/headless"
import type { VaultHandle } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import {
  applyForCard,
  bindCardAuth,
  completeIndependentWithdrawal,
  createAndFundVault,
  fastWithdraw,
  issueCard,
  recoverControl,
  recoverVaults,
  replaceCard,
  topUpVault,
  withCardAuth,
  withdrawRefusal,
} from "../../../src/flows/card/cardFlows"
import type { CardChain, CardDeps } from "../../../src/flows/card/cardPorts"
import { fakeCardSystem } from "./fakeCardSystem"

const ACCOUNT = `0x${"ab".repeat(32)}`
const UNITS_PER_CENT = 10n ** 16n
const APPLICATION = {
  email: "a@b.c",
  phone: "+441234567890",
  firstName: "Ada",
  lastName: "Lovelace",
  birthDate: "1990-01-01",
  countryOfResidence: "GB",
}

function vaultHandle(
  index: number,
  address = `0x${(0x100 + index).toString(16).padStart(64, "0")}`,
) {
  const text = (value: string) => ({ toString: () => value })
  return {
    version: { id: "r1" },
    instance: { address: text(address) },
    keys: {
      index,
      salt: text(`0xsalt${index}`),
      recovery: { publicKey: { x: 0xabcn, y: 0xdefn } },
      publicKeys: text(`0xpublic${index}`),
      privacyKeys: {
        masterNullifierHidingSecretKey: text("0xnhk"),
        masterIncomingViewingSecretKey: text("0xivsk"),
        masterOutgoingViewingSecretKey: text("0xovsk"),
        masterTaggingSecretKey: text("0xtsk"),
        masterMessageSigningPublicKey: text("0xmspk"),
        masterFallbackPublicKey: text("0xfbpk"),
      },
    },
  } as unknown as VaultHandle
}

type Call = [string, ...unknown[]]

function setup(
  options: {
    scan?: number[]
    maxNote?: bigint
    exit?: { requested: bigint; paidOut: bigint; payoutAt: bigint }
    l2Now?: bigint
  } = {},
) {
  const system = fakeCardSystem()
  const chainCalls: Call[] = []
  const signed: { field: bigint }[] = []
  const chain: CardChain = {
    maxNoteAmount: async () => options.maxNote ?? 1000n,
    l2Now: async () => options.l2Now ?? 0n,
    scan: async () =>
      (options.scan ?? []).map(
        (index) => ({ index, l2BlockNumber: 1, ...(vaultHandle(index) as object) } as never),
      ),
    handle: async (index) => vaultHandle(index),
    register: async (vault) => void chainCalls.push(["register", vault.keys.index]),
    createAndFund: async (vault, units) => (
      chainCalls.push(["createAndFund", vault.keys.index, units]), { txHash: "0x1" }
    ),
    topUp: async (_vault, units) => (chainCalls.push(["topUp", units]), { txHash: "0x2" }),
    withdraw: async (_vault, permit) => (
      chainCalls.push(["withdraw", permit.amount, permit.nonce]), { txHash: "0x3" }
    ),
    requestExit: async (_vault, units) => (
      chainCalls.push(["requestExit", units]), { txHash: "0x4" }
    ),
    completeExit: async (_vault, units) => (
      chainCalls.push(["completeExit", units]), { txHash: "0x5" }
    ),
    addCardCosigned: async (_vault, permit) => (
      chainCalls.push(["addCardCosigned", permit.cardId, permit.nonce]), { txHash: "0x6" }
    ),
    setCaps: async (_vault, caps) => (
      chainCalls.push(["setCaps", caps.perTxnCents, caps.perDayCents]), { txHash: "0x7" }
    ),
    recoverController: async (_vault, nonce) => (
      chainCalls.push(["recoverController", nonce]), { txHash: "0x8" }
    ),
    readState: async () => ({
      controller: {} as never,
      caps: {} as never,
      cards: [],
      exit: options.exit ?? { requested: 0n, paidOut: 0n, payoutAt: 0n },
    }),
  }
  let n = 0
  const api = new CardApiClient({
    accountApiUrl: "http://account.test",
    cardApiUrl: "http://card.test",
    fetch: system.fetch,
    now: () => Date.now(),
    nonce: () => (n++).toString(16).padStart(16, "0"),
  })
  const deps: CardDeps = {
    api,
    chain,
    auth: {
      account: ACCOUNT,
      masterSecret: async () => new Fr(0x1234n),
      signBind: async (field): Promise<BindProof> => {
        signed.push({ field })
        return {
          accountKind: "schnorr",
          signingPublicKey: "00".repeat(64),
          salt: "0x01",
          publicKeys: "0xpk",
          signature: "ff",
        }
      },
    },
    now: () => Date.now(),
    sleep: async () => {},
    unitsPerCent: UNITS_PER_CENT,
  }
  return { system, chainCalls, signed, deps }
}

describe("card auth", () => {
  it("binds the key with the account's signature over the bind field, then signs each call", async () => {
    const { system, signed, deps } = setup()
    system.routes.set("GET /applications/me", () => ({ status: 200, body: { status: "pending" } }))
    await withCardAuth(deps, () => deps.api.application())
    expect(system.binds).toHaveLength(1)
    const bind = system.binds[0] as {
      cardAuthPub: string
      saltEpoch: number
      expiry: number
      accountKind: string
    }
    expect(bind.accountKind).toBe("schnorr")
    const expected = bindFieldOf(
      cardBindMessage({
        account: ACCOUNT,
        cardAuthPubHex: bind.cardAuthPub,
        saltEpoch: bind.saltEpoch,
        expiryMs: bind.expiry,
      }),
    )
    expect(signed).toEqual([{ field: expected }])
    expect(system.calls.at(-1)).toMatchObject({ method: "GET", path: "/applications/me" })
  })

  it("binds once for a session of calls", async () => {
    const { system, deps } = setup()
    system.routes.set("GET /cards", () => ({ status: 200, body: [] }))
    await withCardAuth(deps, () => deps.api.listCards())
    await withCardAuth(deps, () => deps.api.listCards())
    expect(system.binds).toHaveLength(1)
  })

  it("binds again once when the server no longer knows the key (rebind)", async () => {
    const { system, deps } = setup()
    system.routes.set("GET /cards", () => ({ status: 200, body: [] }))
    await withCardAuth(deps, () => deps.api.listCards())
    system.forgetKeys()
    await withCardAuth(deps, () => deps.api.listCards())
    expect(system.binds).toHaveLength(2)
    expect(system.binds[1]!.cardAuthPub).toBe(system.binds[0]!.cardAuthPub)
  })

  it("does not loop when a rebind does not help", async () => {
    const { system, deps } = setup()
    await bindCardAuth(deps)
    system.routes.set("GET /cards", () => ({ status: 401, body: { error: "card_auth_not_bound" } }))
    await expect(withCardAuth(deps, () => deps.api.listCards())).rejects.toMatchObject({
      code: "card.refused",
    })
    expect(system.binds).toHaveLength(2)
  })
})

describe("application", () => {
  it("sends the application, phone and email included, signed", async () => {
    const { system, deps } = setup()
    system.routes.set("POST /applications", () => ({ status: 200, body: { status: "pending" } }))
    expect(await applyForCard(deps, APPLICATION)).toEqual({ status: "pending" })
    const call = system.calls.find((c) => c.path === "/applications")!
    expect(JSON.parse(call.body)).toEqual({ application: APPLICATION })
  })
})

describe("create and fund", () => {
  it("creates the Vault at the first free index and registers it with its privacy keys", async () => {
    const { system, chainCalls, deps } = setup({ scan: [0, 1] })
    system.routes.set("GET /vaults", () => ({
      status: 200,
      body: [{ index: 2, address: "0xaaa" }],
    }))
    system.routes.set("POST /vaults", () => ({
      status: 200,
      body: { address: "x", status: "pending" },
    }))
    const vault = await createAndFundVault(deps, 500n)
    expect(vault.keys.index).toBe(3)
    expect(chainCalls).toEqual([["createAndFund", 3, 500n]])
    const registered = JSON.parse(
      system.calls.find((c) => c.method === "POST" && c.path === "/vaults")!.body,
    )
    expect(registered).toMatchObject({
      index: 3,
      storeKeys: true,
      privacyKeys: {
        nhk: "0xnhk",
        ivsk: "0xivsk",
        ovsk: "0xovsk",
        tsk: "0xtsk",
        mspk: "0xmspk",
        fbpk: "0xfbpk",
        salt: "0xsalt3",
        publicKeys: "0xpublic3",
      },
    })
  })

  it("registers nothing with the Card System when the L2 transaction fails", async () => {
    const { system, deps } = setup()
    system.routes.set("GET /vaults", () => ({ status: 200, body: [] }))
    deps.chain.createAndFund = async () => {
      throw new WalletError("tx.failed")
    }
    await expect(createAndFundVault(deps, 5n)).rejects.toMatchObject({ code: "tx.failed" })
    expect(system.calls.some((c) => c.method === "POST" && c.path === "/vaults")).toBe(false)
  })

  it("tops up in parts of the token's single-move cap", async () => {
    const { chainCalls, deps } = setup({ maxNote: 1000n })
    await topUpVault(deps, vaultHandle(0), 2500n)
    expect(chainCalls).toEqual([
      ["topUp", 1000n],
      ["topUp", 1000n],
      ["topUp", 500n],
    ])
  })
})

describe("issue and replace", () => {
  const permit = {
    cardId: "prov_card_1",
    vault: `0x${"1".repeat(64)}`,
    nonce: "77",
    expiry: 123,
    signature: { r: "1", s: "2" },
  }

  it("waits for the funds, issues the card, then adds it to the Vault with the co-signature", async () => {
    const vault = vaultHandle(0, permit.vault)
    const { system, chainCalls, deps } = setup()
    let polls = 0
    system.routes.set("GET /vaults/" + permit.vault, () => ({
      status: 200,
      body: { address: permit.vault, funded: ++polls >= 3 },
    }))
    system.routes.set("POST /cards", () => ({
      status: 200,
      body: { id: "c1", status: "active", last4: "4821" },
    }))
    system.routes.set("POST /cards/c1/cosign-add", () => ({ status: 200, body: permit }))
    system.routes.set("GET /cards", () => ({
      status: 200,
      body: [{ id: "c1", status: "active", last4: "4821" }],
    }))
    const card = await issueCard(deps, vault)
    expect(polls).toBe(3)
    expect(card.id).toBe("c1")
    expect(chainCalls).toEqual([["addCardCosigned", "prov_card_1", "77"]])
    const order = system.calls
      .map((c) => c.path)
      .filter((p) => p.startsWith("/cards") || p.startsWith("/vaults/"))
    expect(order.indexOf("/cards")).toBeGreaterThan(order.lastIndexOf(`/vaults/${permit.vault}`))
  })

  it("replaces a card and adds the new one to the Vault the server names", async () => {
    const { system, chainCalls, deps } = setup()
    system.routes.set("POST /cards/c1/replace", () => ({
      status: 200,
      body: { id: "c2", status: "active", last4: "9999" },
    }))
    system.routes.set("POST /cards/c2/cosign-add", () => ({
      status: 200,
      body: { ...permit, cardId: "prov_card_2" },
    }))
    system.routes.set("GET /cards", () => ({
      status: 200,
      body: [{ id: "c2", status: "active", last4: "9999" }],
    }))
    const card = await replaceCard(deps, "c1", [vaultHandle(0, permit.vault)])
    expect(card.last4).toBe("9999")
    expect(chainCalls).toEqual([["addCardCosigned", "prov_card_2", "77"]])
  })

  it("refuses to add a card to a Vault that the account does not hold", async () => {
    const { system, deps } = setup()
    system.routes.set("POST /cards/c1/replace", () => ({ status: 200, body: { id: "c2" } }))
    system.routes.set("POST /cards/c2/cosign-add", () => ({ status: 200, body: permit }))
    await expect(
      replaceCard(deps, "c1", [vaultHandle(0, `0x${"2".repeat(64)}`)]),
    ).rejects.toMatchObject({
      code: "invariant",
    })
  })
})

describe("withdrawals", () => {
  const vault = vaultHandle(0, `0x${"1".repeat(64)}`)

  it("requests a co-signature for each part and sends each with its own nonce", async () => {
    const { system, chainCalls, deps } = setup({ maxNote: 1000n })
    let n = 0
    system.routes.set(`POST /vaults/${vault.instance.address}/withdrawals`, (body) => ({
      status: 200,
      body: {
        nonce: String(++n),
        expiry: 99,
        units: JSON.parse(body).units,
        signature: { r: "1", s: "2" },
      },
    }))
    await fastWithdraw(deps, vault, 2100n)
    expect(chainCalls).toEqual([
      ["withdraw", 1000n, "1"],
      ["withdraw", 1000n, "2"],
      ["withdraw", 100n, "3"],
    ])
  })

  it("waits and asks again while a payment of the Vault is in flight", async () => {
    const { system, chainCalls, deps } = setup()
    let asks = 0
    system.routes.set(`POST /vaults/${vault.instance.address}/withdrawals`, () =>
      ++asks < 3
        ? { status: 409, body: { error: "payment_in_progress" } }
        : {
            status: 200,
            body: { nonce: "9", expiry: 1, units: "5", signature: { r: "1", s: "2" } },
          },
    )
    await fastWithdraw(deps, vault, 5n)
    expect(asks).toBe(3)
    expect(chainCalls).toEqual([["withdraw", 5n, "9"]])
  })

  it("reports what is available when the Card System refuses, and sends no transaction", async () => {
    const { system, chainCalls, deps } = setup()
    system.routes.set(`POST /vaults/${vault.instance.address}/withdrawals`, () => ({
      status: 409,
      body: {
        error: "not_available",
        availableUnits: "700",
        reasons: ["open_purchases", "late_charge_reserve"],
      },
    }))
    const error = await fastWithdraw(deps, vault, 900n).catch((e: unknown) => e)
    expect(withdrawRefusal(error)).toEqual({
      availableUnits: 700n,
      reasons: ["open_purchases", "late_charge_reserve"],
    })
    expect(chainCalls).toEqual([])
  })

  it("completes an independent withdrawal in parts after the payout time", async () => {
    const { chainCalls, deps } = setup({
      maxNote: 1000n,
      l2Now: 5_000n,
      exit: { requested: 2500n, paidOut: 500n, payoutAt: 4_000n },
    })
    await completeIndependentWithdrawal(deps, vault)
    expect(chainCalls).toEqual([
      ["completeExit", 1000n],
      ["completeExit", 1000n],
    ])
  })

  it("refuses to complete an independent withdrawal before the payout time", async () => {
    const { chainCalls, deps } = setup({
      l2Now: 100n,
      exit: { requested: 10n, paidOut: 0n, payoutAt: 4_000n },
    })
    await expect(completeIndependentWithdrawal(deps, vault)).rejects.toMatchObject({
      code: "invariant",
    })
    expect(chainCalls).toEqual([])
  })

  it("refuses to complete when nothing was requested", async () => {
    const { deps } = setup()
    await expect(completeIndependentWithdrawal(deps, vault)).rejects.toMatchObject({
      code: "invariant",
    })
  })
})

describe("recovery", () => {
  it("registers each Vault of the chain scan with the PXE and with the Card System", async () => {
    const { system, chainCalls, deps } = setup({ scan: [0, 2] })
    system.routes.set("POST /vaults", () => ({ status: 200, body: { status: "registered" } }))
    const found = await recoverVaults(deps)
    expect(found.map((v) => v.keys.index)).toEqual([0, 2])
    expect(chainCalls).toEqual([
      ["register", 0],
      ["register", 2],
    ])
    expect(system.calls.filter((c) => c.method === "POST" && c.path === "/vaults")).toHaveLength(2)
  })
})

describe("recovery of control", () => {
  it("asks the chain to take control with a nonce from the clock", async () => {
    const { chainCalls, deps } = setup()
    deps.now = () => 1234
    await recoverControl(deps, vaultHandle(0))
    expect(chainCalls).toEqual([["recoverController", 1234n]])
  })
})
