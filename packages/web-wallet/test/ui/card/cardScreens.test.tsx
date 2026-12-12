// The card screens over a fake CardPort: no services, no chain.
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { CardVault, CardVaultState } from "@obsidion/sdk"
import copy from "@obsidion/wallet-features/card/card.copy"
import { CENT } from "@obsidion/wallet-features/card/cardView"
import type { CardPort } from "@obsidion/wallet-features/card/cardPort"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CardProvider } from "../../../src/ui/card/CardProvider"
import { CardScreens } from "../../../src/ui/card/CardRoutes"

const NOW_MS = 1_760_000_000_000
const NOW_S = NOW_MS / 1000
const dollars = (n: number) => BigInt(n) * 100n * CENT
const vault = { index: 0, address: new AztecAddress(new Fr(7n)) } as unknown as CardVault

const card = (over: Record<string, unknown> = {}) => ({
  cardId: "card_1",
  cardHash: "0x1",
  status: "active",
  userLocked: false,
  providerStatus: null,
  providerLockSynced: true,
  vault: null,
  replacedBy: null,
  registered: true,
  createdAt: 1,
  ...over,
})

const balances = (over: Record<string, unknown> = {}) => ({
  vault: "0x7",
  tokens: String(dollars(100)),
  credit: "0",
  available: String(dollars(60)),
  pending: String(dollars(40)),
  syncedAt: NOW_MS,
  whyNotWithdrawable: ["open_card_payments_need_funds"],
  ...over,
})

const approved = {
  status: "approved",
  providerStatus: null,
  applicationHash: "0x1",
  acceptedTermsAt: 1,
  updatedAt: 1,
}

const APPLICANT = {
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  birthDate: "1815-12-10",
  country: "GB",
}
const NEVER = 0xffffffffffffffffn
const period = (txn: number, day: number, from = 0n, until = NEVER) => ({
  txnCap: BigInt(dollars(txn)),
  dayCap: BigInt(dollars(day)),
  from,
  until,
})

/** The Vault's notes as the sdk reads them: one open caps period, no exit, no cards. */
const vaultState = (over: Partial<CardVaultState> = {}): CardVaultState => ({
  deployed: true,
  claimed: true,
  control: {
    controller: vault.address,
    controllerNext: vault.address,
    controllerAt: 0n,
    cosigner: new Fr(2n),
    cosignerNext: new Fr(2n),
    cosignerAt: 0n,
  },
  purse: { credit: 0n, exitAmount: 0n, exitAt: NEVER },
  caps: [period(50, 200)],
  cards: [],
  txns: [],
  ...over,
})

/** A port for an account with an approved application and one card. Each test overrides what it reads. */
function fakePort(over: Record<string, unknown> = {}) {
  const port = {
    hasSession: true,
    discover: vi.fn(async () => [vault]),
    createVault: vi.fn(async () => ({ vault, txHash: "0xdeploy" })),
    fund: vi.fn(async () => ({ txHash: "0xfund" })),
    vaultState: vi.fn(async () => vaultState()),
    openSession: vi.fn(async () => undefined),
    apply: vi.fn(async () => ({ ...approved, status: "pending" })),
    application: vi.fn(async () => approved),
    issueAndAddCard: vi.fn(async () => card()),
    addCard: vi.fn(async () => ({ txHash: "0xadd" })),
    cards: vi.fn(async () => [card()]),
    lock: vi.fn(async () => card({ status: "locked", userLocked: true })),
    unlock: vi.fn(async () => card()),
    replace: vi.fn(async () => card({ cardId: "card_2" })),
    revealDetails: vi.fn(async () => ({
      number: "4111111111114242",
      cvc: "123",
      expiryMonth: 8,
      expiryYear: 2030,
      name: "A Person",
    })),
    history: vi.fn(async () => ({ approvals: [], decisions: [], vaultTxs: [] })),
    balances: vi.fn(async () => balances()),
    setCaps: vi.fn(async () => ({ txHash: "0xcaps" })),
    withdraw: vi.fn(async () => ({ txHash: "0xwithdraw" })),
    requestExit: vi.fn(async () => ({ txHash: "0xexit" })),
    completeExit: vi.fn(async () => ({ txHash: "0xdone" })),
    changeController: vi.fn(async () => ({ txHash: "0xctl" })),
    ...over,
  }
  return port as typeof port & CardPort
}

let container: HTMLDivElement
let root: Root

// The glass buttons of the design system observe their size; jsdom has no ResizeObserver.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= NoopResizeObserver

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

async function show(path: string, port: CardPort) {
  // A new screen mounts afresh, as a route change does.
  await act(async () => root.render(null))
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <CardProvider port={port} now={() => NOW_MS}>
          <CardScreens />
        </CardProvider>
      </MemoryRouter>,
    ),
  )
  await settle()
}

/** Lets the overview load and the screen render. */
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))

const byId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const text = (id: string) => byId(id)?.textContent ?? undefined

async function click(id: string) {
  const el = byId(id)
  if (!el) throw new Error(`no element ${id}`)
  await act(async () => el.click())
  await settle()
}

async function type(id: string, value: string) {
  const el = byId(id) as HTMLInputElement | null
  if (!el) throw new Error(`no input ${id}`)
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    setter.call(el, value)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

const isDisabled = (id: string) => {
  const el = byId(id)
  return (
    el?.getAttribute("aria-disabled") === "true" ||
    (el as HTMLButtonElement | null)?.disabled === true
  )
}

describe("card home", () => {
  it("shows the Vault balance, the card and its status from the services and the chain", async () => {
    await show("/", fakePort())
    expect(text("card-balance")).toBe("$100.00")
    expect(text("card-status")).toContain(copy.details.card)
    expect(text("card-status")).toContain(copy.details.status.active)
  })

  it("shows what is owed when a payment is unpaid", async () => {
    await show(
      "/",
      fakePort({
        vaultState: async () =>
          vaultState({
            txns: [
              {
                txnHash: new Fr(1n),
                seq: 1n,
                authTime: 1n,
                debitTotal: BigInt(dollars(5)),
                creditTotal: 0n,
                clawback: 0n,
                settled: 0n,
                dayCounted: 0n,
              },
            ],
          }),
      }),
    )
    expect(text("card-shortfall")).toContain("$5.00")
  })

  it("shows the client's error, not empty data, when the services are not reachable", async () => {
    // Fails if a failed read shows a blank balance or an empty card list.
    await show(
      "/",
      fakePort({
        cards: async () => {
          throw new Error("The card service is not reachable")
        },
        balances: async () => {
          throw new Error("The card service is not reachable")
        },
      }),
    )
    expect(text("card-error")).toContain("The card service is not reachable")
    expect(byId("card-balance")).toBeNull()
  })

  it("offers the apply flow when the account has no Vault", async () => {
    await show("/", fakePort({ discover: async () => [], application: async () => undefined }))
    expect(byId("card-go-apply")).not.toBeNull()
  })
})

describe("apply", () => {
  const fresh = (over: Record<string, unknown> = {}) =>
    fakePort({
      discover: vi.fn(async () => []),
      application: vi.fn(async () => undefined),
      cards: vi.fn(async () => []),
      balances: vi.fn(async () => {
        throw new Error("no session")
      }),
      ...over,
    })

  it("needs the terms accepted, shows the identity stub, and sends the application with the time", async () => {
    // Fails if the application goes out without the user accepting the terms.
    const port = fresh()
    await show("/apply", port)
    expect(text("card-terms")).toContain("withdraw your funds at any time")
    expect(text("card-kyc-stub")).toBe(copy.apply.kycStub)
    expect(isDisabled("card-apply-start")).toBe(true)
    await act(async () => byId("card-accept")!.click())
    expect(isDisabled("card-apply-start")).toBe(true)
    for (const [field, value] of Object.entries(APPLICANT)) {
      await type(`card-applicant-${field}`, value)
    }
    expect(isDisabled("card-apply-start")).toBe(false)
    await click("card-apply-start")
    expect(port.createVault).toHaveBeenCalledWith(0)
    expect(port.openSession).toHaveBeenCalled()
    expect(port.apply).toHaveBeenCalledWith(vault, APPLICANT)
  })

  it("shows the failed step's error", async () => {
    const port = fresh({
      openSession: vi.fn(async () => {
        throw new Error("invalid_session")
      }),
    })
    await show("/apply", port)
    await act(async () => byId("card-accept")!.click())
    for (const [field, value] of Object.entries(APPLICANT)) {
      await type(`card-applicant-${field}`, value)
    }
    await click("card-apply-start")
    expect(text("card-error")).toContain("invalid_session")
    expect(port.apply).not.toHaveBeenCalled()
  })

  it("issues the card once the provider approves", async () => {
    const port = fakePort({ cards: async () => [] })
    await show("/apply", port)
    expect(byId("card-apply-approved")).not.toBeNull()
    await click("card-apply-issue")
    expect(port.issueAndAddCard).toHaveBeenCalledWith(vault)
  })

  it("shows a decline with the provider's reason and lets the user try again", async () => {
    const port = fresh({
      application: async () => ({ ...approved, status: "declined" }),
      discover: async () => [vault],
    })
    await show("/apply", port)
    expect(text("card-apply-declined")).toContain(copy.apply.declined)
    expect(byId("card-apply-start")).not.toBeNull()
  })
})

describe("fund", () => {
  it("sends the typed dollars as token units", async () => {
    const port = fakePort()
    await show("/fund", port)
    expect(isDisabled("card-fund-submit")).toBe(true)
    await type("card-fund-amount", "12.34")
    await click("card-fund-submit")
    expect(port.fund).toHaveBeenCalledWith(vault, 1234n * CENT)
    expect(text("card-fund-done")).toBe(copy.fund.done)
  })

  it("refuses an amount with three decimals", async () => {
    await show("/fund", fakePort())
    await type("card-fund-amount", "1.234")
    expect(isDisabled("card-fund-submit")).toBe(true)
  })

  it("shows the error of a failed transfer", async () => {
    await show(
      "/fund",
      fakePort({ fund: async () => Promise.reject(new Error("Not enough funds")) }),
    )
    await type("card-fund-amount", "5")
    await click("card-fund-submit")
    expect(text("card-error")).toContain("Not enough funds")
  })
})

describe("card details", () => {
  it("reveals the number from the device decryption and hides it again", async () => {
    const port = fakePort()
    await show("/details", port)
    await click("card-reveal")
    expect(port.revealDetails).toHaveBeenCalledWith("card_1")
    expect(text("card-number")).toContain("4111111111114242")
    expect(text("card-cvc")).toContain("123")
    await click("card-hide")
    expect(byId("card-number")).toBeNull()
  })

  it("locks the card and says what a lock does not stop", async () => {
    const port = fakePort()
    await show("/details", port)
    expect(text("card-lock-note")).toContain(
      "does not stop a charge the merchant already authorized",
    )
    expect(text("card-lock-note")).toContain("forced charge")
    await click("card-toggle-lock")
    expect(port.lock).toHaveBeenCalledWith("card_1")
  })

  it("unlocks a card the user locked", async () => {
    const port = fakePort({ cards: async () => [card({ status: "locked", userLocked: true })] })
    await show("/details", port)
    await click("card-toggle-lock")
    expect(port.unlock).toHaveBeenCalledWith("card_1")
  })

  it("gives no lock control for a card the provider froze", async () => {
    await show("/details", fakePort({ cards: async () => [card({ status: "frozen" })] }))
    expect(byId("card-toggle-lock")).toBeNull()
    expect(text("card-details-status")).toContain(copy.details.status.frozen)
  })

  it("keeps the lock on screen when the lock call fails", async () => {
    const port = fakePort({
      lock: async () => Promise.reject(new Error("The card service is not reachable")),
    })
    await show("/details", port)
    await click("card-toggle-lock")
    expect(text("card-error")).toContain("not reachable")
  })

  it("replaces the card on the Vault", async () => {
    const port = fakePort()
    await show("/details", port)
    await click("card-replace")
    expect(port.replace).toHaveBeenCalledWith(vault, expect.objectContaining({ cardId: "card_1" }))
  })

  it("asks to add a card that is not on the Vault", async () => {
    const port = fakePort({ cards: async () => [card({ registered: false })] })
    await show("/details", port)
    expect(byId("card-not-on-vault")).not.toBeNull()
    await click("card-add-to-vault")
    expect(port.addCard).toHaveBeenCalled()
  })
})

describe("caps", () => {
  it("shows a changed cap as pending with the time left, and the old cap in force", async () => {
    // Fails if a cap that has not applied is shown as the one in force.
    const port = fakePort({
      vaultState: async () =>
        vaultState({
          caps: [
            period(50, 200, 0n, BigInt(NOW_S + 3 * 3600)),
            period(80, 300, BigInt(NOW_S + 3 * 3600)),
          ],
        }),
    })
    await show("/caps", port)
    expect(text("card-cap-txn")).toContain("$50.00")
    expect(text("card-caps-pending")).toContain("3h 0m")
    expect(text("card-caps-pending")).toContain("$80.00")
  })

  it("sends new caps as token units", async () => {
    const port = fakePort()
    await show("/caps", port)
    await type("card-caps-txn-input", "75")
    await type("card-caps-day-input", "250")
    await click("card-caps-submit")
    expect(port.setCaps).toHaveBeenCalledWith(vault, { txn: dollars(75), day: dollars(250) })
    expect(text("card-caps-sent")).toBe(copy.caps.sent)
  })
})

describe("withdraw", () => {
  it("shows what can be withdrawn and why the rest is held", async () => {
    await show("/withdraw", fakePort())
    expect(text("card-withdrawable")).toContain("$60.00")
    expect(text("card-held-open_card_payments_need_funds")).toBe(
      copy.withdraw.held.open_card_payments_need_funds,
    )
  })

  it("asks the Co-signer path for a fast withdrawal of the typed amount", async () => {
    const port = fakePort()
    await show("/withdraw", port)
    await type("card-withdraw-amount", "10")
    await click("card-withdraw-fast")
    expect(port.withdraw).toHaveBeenCalledWith(vault, dollars(10))
  })

  it("shows the Co-signer's refusal", async () => {
    const port = fakePort({
      withdraw: async () => Promise.reject(new Error("Funds are held for open purchases")),
    })
    await show("/withdraw", port)
    await type("card-withdraw-amount", "99")
    await click("card-withdraw-fast")
    expect(text("card-error")).toContain("Funds are held")
  })

  it("requests an independent withdrawal, shows the wait, then completes it", async () => {
    const waiting = fakePort({
      vaultState: async () =>
        vaultState({
          purse: {
            credit: 0n,
            exitAmount: BigInt(dollars(20)),
            exitAt: BigInt(NOW_S + 42 * 86400),
          },
        }),
    })
    await show("/withdraw", waiting)
    expect(text("card-exit-waiting")).toContain("42d")
    expect(byId("card-exit-complete")).toBeNull()

    const ready = fakePort({
      vaultState: async () =>
        vaultState({
          purse: { credit: 0n, exitAmount: BigInt(dollars(20)), exitAt: BigInt(NOW_S - 1) },
        }),
    })
    await show("/withdraw", ready)
    await click("card-exit-complete")
    expect(ready.completeExit).toHaveBeenCalledWith(vault, dollars(20))

    const port = fakePort()
    await show("/withdraw", port)
    await type("card-withdraw-amount", "30")
    await click("card-exit-request")
    expect(port.requestExit).toHaveBeenCalledWith(vault, dollars(30))
  })
})

describe("history", () => {
  it("shows status, amount and a decline's reason in plain words", async () => {
    const port = fakePort({
      history: async () => ({
        approvals: [
          {
            provider_txn_id: "t1",
            card_id: "card_1",
            amount: String(dollars(12)),
            backing: String(dollars(12)),
            status: "settled",
            reason: "ok",
            auth_time: 1,
            decided_at: 2,
          },
        ],
        decisions: [
          {
            provider_txn_id: "t1",
            card_id: "card_1",
            approved: true,
            reason: "ok",
            system_decline: false,
            latency_ms: 5,
            decided_at: 2,
          },
          {
            provider_txn_id: "t2",
            card_id: "card_1",
            approved: false,
            reason: "cap_txn",
            system_decline: false,
            latency_ms: 5,
            decided_at: 3,
          },
        ],
        vaultTxs: [],
      }),
    })
    await show("/history", port)
    expect(text("card-history-t1-1")).toContain("$12.00")
    expect(text("card-history-t1-1")).toContain(copy.history.approval.settled)
    expect(text("card-history-t2-0")).toContain(copy.history.declines.cap_txn)
  })

  it("says so when there is no activity, and shows the error when the read fails", async () => {
    await show("/history", fakePort())
    expect(text("card-history-empty")).toBe(copy.history.empty)
    await show(
      "/history",
      fakePort({ history: async () => Promise.reject(new Error("invalid_session")) }),
    )
    expect(text("card-error")).toContain("invalid_session")
  })
})

describe("recovery", () => {
  it("finds the Vaults of a new device", async () => {
    const port = fakePort()
    await show("/recovery", port)
    await click("card-recovery-find")
    expect(text("card-vault-0")).toContain(vault.address.toString())
  })

  it("changes the controller from the old account or with the recovery key", async () => {
    const port = fakePort()
    await show("/recovery", port)
    const next = new AztecAddress(new Fr(9n)).toString()
    await type("card-controller-input", next)
    await click("card-controller-recovery")
    expect(port.changeController).toHaveBeenLastCalledWith(vault, expect.anything(), {
      byRecovery: true,
    })
    await type("card-controller-input", next)
    await click("card-controller-old")
    expect(port.changeController).toHaveBeenLastCalledWith(vault, expect.anything(), {
      byRecovery: false,
    })
  })

  it("refuses an address that is not an address", async () => {
    const port = fakePort()
    await show("/recovery", port)
    await type("card-controller-input", "not-an-address")
    expect(text("card-controller-invalid")).toBe(copy.invalidAddress)
    expect(isDisabled("card-controller-old")).toBe(true)
    expect(isDisabled("card-controller-recovery")).toBe(true)
    expect(port.changeController).not.toHaveBeenCalled()
  })
})
