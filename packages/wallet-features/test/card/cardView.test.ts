import { describe, expect, it } from "vitest"
import type { CardInfo, HistoryItem, VaultView } from "@obsidion/card/types"
import {
  activeCard,
  cardStage,
  fastWithdrawMax,
  fundsView,
  heldLines,
  historyRows,
  lockState,
  pastCards,
  pendingDepositLines,
} from "../../src/card/cardView"
import { detailsErrors, normalizePhone } from "../../src/card/kyc"
import { parseCardConfig } from "../../src/card/cardConfig"
import declineCopy from "../../src/card/declineReason.copy"

const card = (over: Partial<CardInfo> = {}): CardInfo => ({
  cardId: "c1",
  status: "active",
  locked: false,
  providerLocked: false,
  exitLock: false,
  last4: "4821",
  expiry: "12/29",
  cardKey: "0x1",
  registered: true,
  ...over,
})

const vault = (over: Partial<VaultView> = {}): VaultView => ({
  address: "0xv",
  available: "412600000",
  credit: "12000000",
  finalBalance: "450000000",
  pendingDeposits: [{ amount: "50000000", availableAt: 1_700_000_000 }],
  reserved: "37400000",
  held: [
    { reason: "reserve", amount: "37400000" },
    { reason: "weird", amount: "1000000" },
    { reason: "buffer", amount: "0" },
  ],
  caps: { perTxn: "100000000", perDay: "500000000" },
  shortfall: "0",
  ...over,
})

describe("card stage", () => {
  it("starts at eligibility with no application", () => {
    expect(cardStage(undefined, undefined)).toBe("eligibility")
  })
  it.each([
    ["received", "pending"],
    ["pending", "pending"],
    ["declined", "declined"],
  ] as const)("%s application shows %s", (status, stage) => {
    expect(cardStage({ status }, [])).toBe(stage)
  })
  it("sets up an approved application with no registered card", () => {
    expect(cardStage({ status: "approved" }, [])).toBe("setup")
    expect(cardStage({ status: "approved" }, [card({ registered: false })])).toBe("setup")
    expect(cardStage({ status: "finalized" }, [card()])).toBe("card")
  })
  it("picks the newest live card and lists the cancelled ones", () => {
    const cards = [card({ cardId: "a", status: "cancelled" }), card({ cardId: "b" })]
    expect(activeCard(cards)?.cardId).toBe("b")
    expect(pastCards(cards).map((c) => c.cardId)).toEqual(["a"])
  })
})

describe("lock state", () => {
  it("tells a user lock from a lock only the provider or a withdrawal can lift", () => {
    expect(lockState(card())).toEqual({ kind: "open" })
    expect(lockState(card({ locked: true }))).toMatchObject({ kind: "locked", liftable: true })
    expect(lockState(card({ providerLocked: true }))).toMatchObject({
      kind: "provider",
      liftable: false,
    })
    expect(lockState(card({ exitLock: true }))).toMatchObject({ kind: "exit", liftable: false })
  })
})

describe("funds", () => {
  it("formats the figures under the card", () => {
    expect(fundsView(vault(), 6)).toEqual({
      available: "$412.60",
      held: "$37.40",
      vaultTotal: "$450.00",
      credit: "$12.00",
      shortfall: undefined,
    })
  })
  it("never counts card credit in a fast withdrawal", () => {
    expect(fastWithdrawMax(vault())).toBe(400_600_000n)
    expect(fastWithdrawMax(vault({ available: "5", credit: "9" }))).toBe(0n)
  })
  it("says when each deposit can be spent and why funds are held", () => {
    expect(pendingDepositLines(vault(), 6)).toHaveLength(1)
    expect(pendingDepositLines(vault(), 6)[0]).toContain("$50.00")
    const lines = heldLines(vault().held, 6)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain("$37.40")
  })
})

describe("history", () => {
  const items: HistoryItem[] = [
    {
      txnId: "1",
      cardId: "c1",
      status: "settled",
      amount: "64990000",
      merchant: "Amazon",
      mcc: "5942",
      category: "Books",
      authTime: 100,
    },
    {
      txnId: "2",
      cardId: "c1",
      status: "declined",
      amount: "5990000",
      merchant: "Spotify",
      mcc: "5815",
      category: "Media",
      authTime: 200,
      declineReason: "per_day_cap",
    },
    {
      txnId: "3",
      cardId: "c1",
      status: "refund",
      amount: "12000000",
      merchant: "Uber",
      mcc: "4121",
      category: "Taxi",
      authTime: 150,
    },
  ]
  it("sorts newest first, signs credits, and words a decline", () => {
    const rows = historyRows(items, 6, 1_000_000)
    expect(rows.map((r) => r.id)).toEqual(["2", "3", "1"])
    expect(rows[1]?.amount).toBe("+$12.00")
    expect(rows[2]?.amount).toBe("-$64.99")
    expect(rows[0]?.why).toBe(declineCopy.per_day_cap)
    expect(rows[1]?.why).toBeUndefined()
  })
})

describe("details form", () => {
  it("lists what is wrong in order", () => {
    expect(detailsErrors({ email: "x", phone: "12", accepted: false })).toEqual([
      "email",
      "phone",
      "terms",
    ])
    expect(
      detailsErrors({ email: "ana@example.com", phone: "+52 55 1234 5678", accepted: true }),
    ).toEqual([])
    expect(normalizePhone("+52 55-1234")).toBe("+52551234")
  })
})

describe("config", () => {
  it("is off and local by default, and reads the card keys", () => {
    const c = parseCardConfig({})
    expect(c).toMatchObject({
      enabled: false,
      sandbox: false,
      apiUrl: "http://127.0.0.1:21110",
      countries: ["MX"],
    })
    expect(c.program).toBeUndefined()
    const on = parseCardConfig({
      VITE_CARD_ENABLED: "true",
      VITE_CARD_SANDBOX: "true",
      VITE_CARD_COUNTRIES: "mx, br",
      VITE_CARD_PROGRAM: JSON.stringify({
        token: "0x1",
        settlement: "0x2",
        signerRegistry: "0x3",
        cosigner: { x: "0x4", y: "0x5" },
        caps: { perTxn: "1", perDay: "2" },
      }),
    })
    expect(on.enabled && on.sandbox).toBe(true)
    expect(on.countries).toEqual(["MX", "BR"])
    expect(on.program?.settlement).toBe("0x2")
    expect(parseCardConfig({ VITE_CARD_PROGRAM: "{" }).program).toBeUndefined()
  })
})
