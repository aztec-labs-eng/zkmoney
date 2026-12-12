import { WalletError } from "@obsidion/core/errors"
import type { CardRow, QueryState, VaultSummary } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { activeCard, cardLock, cardPhase, exitStatus, ownerMismatch } from "../../src/card/cardView"

const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })
const pending = { status: "pending", refreshing: false } as QueryState<never>
const failed = (error: unknown) =>
  ({ status: "failed", error, refreshing: false } as QueryState<never>)
const vault = ready({} as VaultSummary)
const row = (over: Partial<CardRow>): CardRow => ({
  card_id: "card_a",
  status: "active",
  user_locked: false,
  provider_locked: false,
  provider_blocked: false,
  system_locked: false,
  registered_at: "t",
  replaced_at: null,
  issued_at: "t",
  ...over,
})

describe("cardPhase", () => {
  it("sends an account the View does not know to setup", () => {
    const unknown = new WalletError("card.refused", "GET /vault: 404", { data: { status: "404" } })
    expect(cardPhase({ vault: failed(unknown), application: pending, cards: pending })).toBe(
      "setup",
    )
  })

  it("reports another failure as a failure, not as setup", () => {
    const down = new WalletError("card.unreachable")
    expect(cardPhase({ vault: failed(down), application: pending, cards: pending })).toBe("failed")
    const refused = new WalletError("card.refused", "x", { data: { status: "409" } })
    expect(cardPhase({ vault: failed(refused), application: pending, cards: pending })).toBe(
      "failed",
    )
  })

  it("follows the application, then the card", () => {
    const at = (status: string, cards: QueryState<CardRow[]>) =>
      cardPhase({ vault, application: ready({ status }), cards })
    expect(at("none", pending)).toBe("apply")
    expect(at("pending", pending)).toBe("pending")
    expect(at("declined", pending)).toBe("declined")
    expect(at("approved", ready([]))).toBe("issue")
    expect(at("approved", ready([row({ status: "canceled" })]))).toBe("issue")
    expect(at("finalized", ready([row({})]))).toBe("active")
  })

  it("waits while a read is out", () => {
    expect(cardPhase({ vault: pending, application: pending, cards: pending })).toBe("loading")
    expect(cardPhase({ vault, application: ready({ status: "approved" }), cards: pending })).toBe(
      "loading",
    )
  })
})

describe("card selectors", () => {
  it("picks the newest card that is not cancelled", () => {
    const cards = [
      row({ card_id: "a" }),
      row({ card_id: "b", status: "canceled" }),
      row({ card_id: "c" }),
    ]
    expect(activeCard(cards)?.card_id).toBe("c")
    expect(activeCard([row({ status: "canceled" })])).toBeUndefined()
  })

  it("says who locked a card", () => {
    expect(cardLock(row({}))).toBe("none")
    expect(cardLock(row({ user_locked: true }))).toBe("user")
    expect(cardLock(row({ user_locked: true, system_locked: true }))).toBe("system")
    expect(cardLock(row({ provider_blocked: true }))).toBe("system")
  })

  it("times an independent withdrawal against the Vault's exit time", () => {
    expect(exitStatus({ exitAmount: 0n, exitAt: 0 }, 100)).toBeUndefined()
    expect(exitStatus({ exitAmount: 5n, exitAt: 160 }, 100)).toEqual({
      amount: 5n,
      ready: false,
      remainingSeconds: 60,
    })
    expect(exitStatus({ exitAmount: 5n, exitAt: 160 }, 160)?.ready).toBe(true)
  })

  it("finds a Vault that another owner holds, once a pending owner's time has come", () => {
    const chain = { owner: "0xA", pendingOwner: "0xB", ownerAt: 200 }
    expect(ownerMismatch(chain, "0xa", 100)).toBe(false)
    expect(ownerMismatch(chain, "0xa", 200)).toBe(true)
    expect(ownerMismatch(chain, "0xb", 200)).toBe(false)
  })
})
