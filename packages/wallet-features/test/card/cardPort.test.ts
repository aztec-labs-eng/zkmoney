import { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import type { CardVault } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { parseCardConfig } from "../../src/card/cardConfig"
import { loadCardOverview, runApply, type CardPort } from "../../src/card/cardPort"

const UNREACHABLE = "The card service is not reachable"
const APPROVED = {
  status: "approved",
  providerStatus: null,
  applicationHash: "0x1",
  acceptedTermsAt: 1,
  updatedAt: 1,
} as const
const APPLICANT = {
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  birthDate: "1815-12-10",
  country: "GB",
}
const vault = { index: 0, address: { toString: () => "0xvault" } } as unknown as CardVault

/** A port whose members each reject, so a test overrides only what it reads. */
function port(overrides: Partial<CardPort>): CardPort {
  const refuse = (name: string) => () => Promise.reject(new Error(`${name} not faked`))
  return {
    hasSession: false,
    discover: refuse("discover"),
    createVault: refuse("createVault"),
    fund: refuse("fund"),
    vaultState: refuse("vaultState"),
    openSession: refuse("openSession"),
    apply: refuse("apply"),
    application: refuse("application"),
    issueAndAddCard: refuse("issueAndAddCard"),
    addCard: refuse("addCard"),
    cards: refuse("cards"),
    lock: refuse("lock"),
    unlock: refuse("unlock"),
    replace: refuse("replace"),
    revealDetails: refuse("revealDetails"),
    history: refuse("history"),
    balances: refuse("balances"),
    setCaps: refuse("setCaps"),
    withdraw: refuse("withdraw"),
    requestExit: refuse("requestExit"),
    completeExit: refuse("completeExit"),
    changeController: refuse("changeController"),
    ...overrides,
  } as unknown as CardPort
}

describe("loadCardOverview", () => {
  it("finds no Vault on a fresh account and reads nothing else", async () => {
    const openSession = vi.fn()
    const overview = await loadCardOverview(port({ discover: async () => [], openSession }))
    expect(overview.vault).toBeUndefined()
    expect(openSession).not.toHaveBeenCalled()
  })

  it("reads each service view and keeps one failure from hiding the others", async () => {
    // Fails if a failed balances read blanks the card list, or shows a failed read as empty data.
    const overview = await loadCardOverview(
      port({
        discover: async () => [vault],
        openSession: async () => undefined,
        vaultState: async () => ({ deployed: true, claimed: true, caps: [], cards: [], txns: [] }),
        application: async () => APPROVED,
        cards: async () => [
          {
            cardId: "c1",
            cardHash: "0x1",
            status: "active",
            userLocked: false,
            providerStatus: null,
            providerLockSynced: true,
            vault: null,
            replacedBy: null,
            createdAt: 1,
          },
        ],
        balances: async () => {
          throw new Error("stale_vault")
        },
      }),
    )
    expect(overview.cards).toHaveLength(1)
    expect(overview.application?.status).toBe("approved")
    expect(overview.balances).toBeUndefined()
    expect(overview.errors.balances).toBe("stale_vault")
    expect(overview.errors.cards).toBeUndefined()
  })

  it("shows the session failure on every service read and still reads the chain", async () => {
    const overview = await loadCardOverview(
      port({
        discover: async () => [vault],
        openSession: async () => {
          throw new Error(UNREACHABLE)
        },
        vaultState: async () => ({ deployed: true, claimed: true, caps: [], cards: [], txns: [] }),
      }),
    )
    expect(overview.errors.application).toBe(UNREACHABLE)
    expect(overview.errors.balances).toBe(UNREACHABLE)
    expect(overview.vaultState?.deployed).toBe(true)
  })

  it("marks a card as on the Vault only when the Vault holds its card hash", async () => {
    // Fails if the card shows as usable before its Card note is on the Vault.
    const view = (cardId: string, cardHash: string) => ({
      cardId,
      cardHash,
      status: "active" as const,
      userLocked: false,
      providerStatus: null,
      providerLockSynced: true,
      vault: null,
      replacedBy: null,
      createdAt: 1,
    })
    const overview = await loadCardOverview(
      port({
        discover: async () => [vault],
        openSession: async () => undefined,
        vaultState: async () => ({
          deployed: true,
          claimed: true,
          caps: [],
          cards: [{ cardHash: new Fr(1n), activeFrom: 0n, activeUntil: 0n }],
          txns: [],
        }),
        application: async () => APPROVED,
        cards: async () => [view("on", "0x1"), view("off", "0x2")],
        balances: async () => Promise.reject(new Error(UNREACHABLE)),
      }),
    )
    expect(overview.cards.map((c) => [c.cardId, c.registered])).toEqual([
      ["on", true],
      ["off", false],
    ])
  })

  it("reuses an open session", async () => {
    const openSession = vi.fn()
    await loadCardOverview(
      port({
        hasSession: true,
        discover: async () => [vault],
        openSession,
        vaultState: async () => ({ deployed: true, claimed: true, caps: [], cards: [], txns: [] }),
        application: async () => undefined,
        cards: async () => [],
        balances: async () => {
          throw new Error("x")
        },
      }),
    )
    expect(openSession).not.toHaveBeenCalled()
  })
})

describe("runApply", () => {
  it("creates the Vault, opens the session and applies, in that order", async () => {
    // Fails if the application is sent before the Vault exists or before the session opens.
    const order: string[] = []
    const stages: string[] = []
    const result = await runApply(
      port({
        createVault: async () => {
          order.push("createVault")
          return { vault, txHash: "0x1", claimTxHash: "0x2" }
        },
        openSession: async () => void order.push("openSession"),
        apply: async () => {
          order.push("apply")
          return { ...APPROVED, status: "pending" }
        },
      }),
      { vault: undefined, applicant: APPLICANT, onStage: (s) => stages.push(s) },
    )
    expect(order).toEqual(["createVault", "openSession", "apply"])
    expect(stages).toEqual(["vault", "session", "apply", "done"])
    expect(result.application.status).toBe("pending")
  })

  it("does not deploy a second Vault for an account that has one", async () => {
    const createVault = vi.fn()
    await runApply(
      port({
        createVault,
        openSession: async () => undefined,
        apply: async () => ({ ...APPROVED, status: "pending" }),
      }),
      { vault, applicant: APPLICANT, onStage: () => undefined },
    )
    expect(createVault).not.toHaveBeenCalled()
  })

  it("stops at a failed step and shows its error", async () => {
    const apply = vi.fn()
    await expect(
      runApply(
        port({
          openSession: async () => {
            throw new Error("invalid_session")
          },
          apply,
        }),
        { vault, applicant: APPLICANT, onStage: () => undefined },
      ),
    ).rejects.toThrow("invalid_session")
    expect(apply).not.toHaveBeenCalled()
  })
})

describe("parseCardConfig", () => {
  const good = {
    apiUrl: "http://a",
    cosignerUrl: "http://c",
    vaultManagerKey: "k",
    settlement: "0x1",
    signerRegistry: "0x2",
    cosignerKeyHash: "0x3",
    signerImage: "0x4",
    caps: { txn: "1", day: "2" },
  }

  it("parses a full config", () => {
    expect(parseCardConfig(JSON.stringify(good))).toEqual(good)
  })

  it("names the field that is missing, and gives no default", () => {
    expect(() => parseCardConfig(undefined)).toThrow(WalletError)
    expect(() => parseCardConfig(JSON.stringify({ ...good, apiUrl: "" }))).toThrow(WalletError)
    expect(() => parseCardConfig(JSON.stringify({ ...good, caps: undefined }))).toThrow(WalletError)
  })
})
