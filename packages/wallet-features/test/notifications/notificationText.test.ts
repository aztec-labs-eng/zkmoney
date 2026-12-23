// @vitest-environment node
/** A bell entry names its sender as the activity row does, and quotes its figure in dollars. */
import {
  INTERRUPTED_ERRORS,
  type NotificationEntry,
  type OperationRecord,
  type PayMethod,
  type TokenTransaction,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { truncateMiddle } from "../../src/truncateMiddle"
import { describe, expect, it } from "vitest"
import { errorCatalog } from "../../src/errorCatalog"
import { fmt } from "../../src/fmt"
import copy from "../../src/notifications/notifications.copy"
import {
  notificationText,
  toastLine,
  type ClaimSources,
} from "../../src/flows/notifications/notificationText"
import { payWayInline } from "../../src/flows/payDetails/payWays"
import { shareRequestAmount } from "../../src/splits/sharePay"
import { assetFigure } from "../../src/format"
import { formatTimeLabel } from "../../src/dateLabels"
import { arrivalAt } from "../../src/flows/invest/investAsset"
import { DEPOSIT_PHASE_COPY } from "../../src/depositPhase"

const ZERO = "0x" + "0".repeat(40)
const SENDER = "0x" + "12ab".repeat(16)

const saved = {
  methods: [],
  splits: [],
  contacts: [{ addressKind: "aztec-l2", tag: "alice", name: "Alice Lee" }],
} as unknown as ClaimSources

function received(
  tx: Partial<TokenTransaction>,
  amountAtomic = 5_000_000n,
  decimals = 6,
  claims?: ClaimSources,
) {
  return notificationText(
    {
      about: {
        kind: "receive",
        tx: { amountAtomic, token: { decimals }, ...tx } as TokenTransaction,
      },
    },
    undefined,
    claims,
  )
}
const from = (who: string, amount = "$5.00") => fmt(copy.receive.description, { amount, from: who })

describe("a received payment's entry", () => {
  it("quotes dollars to two places, whole ones too, grouped by thousands, floored", () => {
    expect(received({ from: "alice" }).description).toBe(from("@alice"))
    expect(received({ from: "alice" }, 2_500_000n).description).toBe(from("@alice", "$2.50"))
    expect(received({ from: "alice" }, 1_234_569_999n).description).toBe(
      from("@alice", "$1,234.56"),
    )
  })

  it("names a tag by the name the account saved for it", () => {
    expect(received({ from: "alice" }, 5_000_000n, 6, saved).description).toBe(from("Alice Lee"))
  })

  it("names a mint the faucet, keeps a tag, and cuts an address", () => {
    expect(received({ from: ZERO }).description).toBe(from(copy.receive.faucet))
    expect(received({ senderL2Address: ZERO }).description).toBe(from(copy.receive.faucet))
    expect(received({ from: SENDER }).description).toBe(from(truncateMiddle(SENDER, 15)))
    expect(received({ from: "0xabc", senderL2Address: SENDER }).description).toBe(
      from(truncateMiddle(SENDER, 15)),
    )
    expect(received({}).description).toBe(from(copy.receive.unknown))
  })
})

describe("a new contact's entry", () => {
  const added = (data: { address: string; contactId: string; tag?: string }) =>
    notificationText({
      about: { kind: "event", event: { id: "c", at: 0, kind: "contactAdded", data } },
    }).description

  it("names the contact by its tag, else by its short address", () => {
    const tagged = added({ address: SENDER, contactId: "bob", tag: "bob" })
    const bare = added({ address: SENDER, contactId: SENDER })
    expect(tagged).toBe(fmt(copy.contactAdded.description, { who: "@bob" }))
    expect(bare).not.toBe(tagged)
    expect(bare).not.toContain(SENDER)
  })
})

describe("a contact's request entry", () => {
  const asked = (claims?: ClaimSources) =>
    notificationText(
      {
        about: {
          kind: "incomingRequest",
          request: {
            contactTag: "alice",
            amountAtomic: "12000000",
            tokenDecimals: 6,
            status: "pending",
          },
        },
      } as unknown as NotificationEntry,
      undefined,
      claims,
    ).title

  it("names the requester by their saved name, else by their @tag", () => {
    const amount = shareRequestAmount({ amountAtomic: "12000000", tokenDecimals: 6 })
    expect(asked(saved)).toBe(fmt(copy.incomingRequest.asked, { name: "Alice Lee", amount }))
    expect(asked()).toBe(fmt(copy.incomingRequest.asked, { name: "@alice", amount }))
  })
})

describe("an operation's entry", () => {
  const ended = (record: Partial<OperationRecord>) =>
    notificationText({
      about: {
        kind: "operation",
        record: { operationId: "o", state: "failed", summary: "$1", ...record } as OperationRecord,
      },
    })

  it("reads a settled operation's summary as its line", () => {
    const record = {
      operationId: "o",
      flow: "send",
      state: "settled",
      summary: "$3",
    } as OperationRecord
    expect(notificationText({ about: { kind: "operation", record } }).description).toBe("$3")
  })

  it.each(["sponsorship.feesTooHigh", "sponsorship.allowanceExhausted"] as const)(
    "words a send the sponsorship refused after its screen handed off: %s",
    (code) => {
      const record = {
        operationId: "op-h",
        flow: "send",
        state: "failed",
        summary: "$1",
        failure: { code },
      } as OperationRecord
      const { description } = notificationText({ about: { kind: "operation", record } })
      expect(description).toBe(["$1", errorCatalog[code].words].join(". "))
    },
  )

  it.each([
    ["send", INTERRUPTED_ERRORS.send],
    ["paylink-create", INTERRUPTED_ERRORS.paylinkCreate],
    ["paylink-claim", INTERRUPTED_ERRORS.paylinkClaim],
  ])("words a %s the tab closed on as its activity row does", (flow, row) => {
    expect(ended({ flow, cause: "interrupted" }).description).toBe(["$1", row].join(". "))
  })

  it("words a claim outside its window as the claim screen does, without its summary", () => {
    const failure = { code: "paylink.windowNotOpen" } as const
    expect(ended({ flow: "paylink-claim", failure }).description).toBe(
      errorCatalog["paylink.windowNotOpen"].words,
    )
  })
})

describe("a payer's word that they paid", () => {
  const bank = { id: 2, kind: "bank", country: "GB", format: "gb", name: "Joe", fields: {} }
  const claims = {
    methods: [bank],
    splits: [{ index: 4, shares: [{ payer: { name: "Mia" } }, { payer: { open: true } }] }],
    contacts: [],
  } as unknown as ClaimSources
  const claimed = (request: Record<string, unknown>, known = true) =>
    notificationText(
      {
        about: {
          kind: "claimedPaid",
          request: {
            amountAtomic: "31000000",
            tokenDecimals: 6,
            contactTag: "",
            claimedPaid: { method: 2, at: 1 },
            ...request,
          },
        },
      } as unknown as Pick<NotificationEntry, "about">,
      undefined,
      known ? claims : undefined,
    )
  const way = payWayInline(bank as unknown as PayMethod)

  it("names who says they paid, how much and how, and asks the requester to check it arrived", () => {
    expect(claimed({ split: { index: 4, share: 0 }, note: "Dinner" })).toEqual({
      title: fmt(copy.claimedPaid.title, { who: "Mia", amount: "$31.00" }),
      toast: fmt(copy.claimedPaid.title, { who: "Mia", amount: "$31.00" }),
      description: fmt(copy.claimedPaid.byFor, { method: way, note: "Dinner" }),
    })
    expect(claimed({ contactTag: "ada" }).title).toBe(
      fmt(copy.claimedPaid.title, { who: "@ada", amount: "$31.00" }),
    )
    expect(claimed({}).description).toBe(fmt(copy.claimedPaid.by, { method: way }))
  })

  it("toasts only who says they paid and how much", () => {
    expect(toastLine(claimed({ note: "Dinner", contactTag: "ada" }))).toBe(
      fmt(copy.claimedPaid.title, { who: "@ada", amount: "$31.00" }),
    )
    expect(toastLine({ title: "Sent", description: "To @ada" })).toBe(
      fmt(copy.panel.toast, { title: "Sent", description: "To @ada" }),
    )
  })

  it("says someone where the payer is open or unknown, and any amount as paid you", () => {
    const someone = copy.claimedPaid.someone
    expect(claimed({ split: { index: 4, share: 1 } }).title).toBe(
      fmt(copy.claimedPaid.title, { who: someone, amount: "$31.00" }),
    )
    expect(claimed({ amountAtomic: "0" }).title).toBe(
      fmt(copy.claimedPaid.anyAmount, { who: someone }),
    )
    expect(claimed({ note: "Dinner" }, false).description).toBe(
      fmt(copy.claimedPaid.for, { note: "Dinner" }),
    )
    expect(claimed({}, false).description).toBe(copy.claimedPaid.check)
  })
})

describe("a payer's decline", () => {
  const declined = (request: Record<string, unknown>) =>
    notificationText(
      {
        about: {
          kind: "requestDeclined",
          request: { amountAtomic: "20000000", tokenDecimals: 6, contactTag: "ada", ...request },
        },
      } as unknown as Pick<NotificationEntry, "about">,
      undefined,
      {
        methods: [],
        splits: [{ index: 4, shares: [{ payer: { tag: "mia" } }] }],
        contacts: [],
      } as unknown as ClaimSources,
    )

  it("names who declined, and what they were asked for", () => {
    expect(declined({ note: "Dinner" })).toEqual({
      title: fmt(copy.requestDeclined.title, { who: "@ada" }),
      description: fmt(copy.requestDeclined.amountFor, { amount: "$20.00", note: "Dinner" }),
    })
    expect(declined({ contactTag: "mia", split: { index: 4, share: 0 } })).toEqual({
      title: fmt(copy.requestDeclined.title, { who: "@mia" }),
      description: fmt(copy.requestDeclined.amount, { amount: "$20.00" }),
    })
  })
})

describe("a vault move's burn", () => {
  const burn = (record: Partial<WithdrawalRecord>) =>
    ({ localId: "w1", phase: "done", amount: "25", startTime: 0, ...record } as WithdrawalRecord)
  const sky = (direction: "in" | "out") =>
    burn({ skyMove: { direction } as WithdrawalRecord["skyMove"] })
  const vault = burn({ vaultMove: { holdingId: "vault", nonce: "0x01" } })
  const ended = (
    record: WithdrawalRecord,
    move?: { direction: "in" | "out"; intoHoldingId?: string },
  ) =>
    notificationText({
      about: {
        kind: "bridgeEnded",
        item: { kind: "bridge.withdrawal", record },
        outcome: "done",
        migration: false,
        ...(move ? { move } : {}),
      } as NotificationEntry["about"],
    })

  it.each(["in", "out"] as const)(
    "reads as a Sky move %s does, not as a withdrawal",
    (direction) => {
      const text = ended(vault, { direction })
      expect(text).toEqual(ended(sky(direction)))
      expect(text).not.toEqual(ended(burn({})))
    },
  )

  it("reads a swap as neither a move to Main nor a withdrawal", () => {
    const text = ended(vault, { direction: "out", intoHoldingId: "vault-b" })
    expect(text.title).not.toEqual(ended(vault, { direction: "out" }).title)
    expect(text.title).not.toEqual(ended(burn({})).title)
  })
})

describe("a backup add", () => {
  type About = Extract<Parameters<typeof notificationText>[0]["about"], { kind: "backupAdd" }>
  const text = (about: Partial<Omit<About, "kind">>) =>
    notificationText({ about: { kind: "backupAdd", step: 2, ...about } })

  it("keeps one title while it runs, and titles each ending apart", () => {
    const running = ([2, 3, 4] as const).map((step) => text({ step }).title)
    expect(new Set(running).size).toBe(1)
    const outcomes = ["protected", "stopped", "attention"] as const
    const titles = [running[0], ...outcomes.map((outcome) => text({ step: 4, outcome }).title)]
    expect(new Set(titles).size).toBe(4)
  })

  it("asks the user to finish while it waits on them, and names a late network on its line", () => {
    expect(text({ waiting: "you" }).title).not.toBe(text({}).title)
    expect(text({ waiting: "you" }).description).toBe(text({}).description)
    expect(text({ step: 3, waiting: "delayed" }).title).toBe(text({ step: 3 }).title)
    expect(text({ step: 3, waiting: "delayed" }).description).not.toBe(
      text({ step: 3 }).description,
    )
  })
})

describe("the earlier address's move", () => {
  it("words moving, funds left and moved apart", () => {
    const texts = (["moving", "left", "moved"] as const).map((state) =>
      notificationText({ about: { kind: "previousMove", state } }),
    )
    expect(new Set(texts.map((t) => t.title)).size).toBe(3)
    expect(new Set(texts.map((t) => t.description)).size).toBe(3)
  })
})

describe("a deposit of an investing asset", () => {
  const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
  const E14 = 10n ** 14n
  const record = {
    phase: "claimed",
    amountAtomic: `${4999n * E14}`,
    netAmount: `${4999n * E14}`,
    fee: `${E14}`,
    tokenAddress: WETH,
    tokenSymbol: "WETH",
    tokenDecimals: 18,
  }
  const ended = (units?: ReadonlyMap<string, string>, deposit: object = record) =>
    notificationText(
      {
        about: {
          kind: "bridgeEnded",
          item: { kind: "bridge.sipaDeposit", record: deposit },
          outcome: "done",
          migration: false,
        } as unknown as NotificationEntry["about"],
      },
      undefined,
      undefined,
      units,
    ).description

  it("names what arrived in the asset's units, never as dollars", () => {
    const figure = ["0.4999", "ETH"].join(" ")

    expect(ended(new Map([[WETH.toLowerCase(), "ETH"]]))).toBe(
      fmt(copy.bridge.arrived, { amount: figure }),
    )
  })

  it("counts wrapped ether as ETH until the assets are read, never as dollars", () => {
    expect(ended()).toBe(fmt(copy.bridge.arrived, { amount: ["0.4999", "ETH"].join(" ") }))
  })

  it("counts ether the address wraps in the asset's units, floored", () => {
    const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
    const wrapped = {
      ...record,
      netAmount: `${499_996n * 10n ** 12n}`,
      tokenAddress: NATIVE,
      rowToken: WETH,
    }

    expect(ended(new Map([[WETH.toLowerCase(), "ETH"]]), wrapped)).toBe(
      fmt(copy.bridge.arrived, { amount: ["0.49999", "ETH"].join(" ") }),
    )
  })
})

describe("a withdrawal of an investing asset", () => {
  const L2_WETH = `0x${"0d".repeat(32)}`
  const ended = (units?: ReadonlyMap<string, string>) =>
    notificationText(
      {
        about: {
          kind: "bridgeEnded",
          item: {
            kind: "bridge.withdrawal",
            record: {
              amount: "0.25",
              tokenDecimals: 18,
              phase: "done",
              recipient: `0x${"b0".repeat(20)}`,
              deployment: { l2Token: L2_WETH },
              executorUnwrap: { executor: `0x${"e0".repeat(20)}`, nonce: `0x${"01".repeat(32)}` },
            },
          },
          outcome: "done",
          migration: false,
        } as unknown as NotificationEntry["about"],
      },
      undefined,
      undefined,
      units,
    ).description

  it("names its burn in the asset's units, never as dollars", () => {
    const figure = ["0.25", "ETH"].join(" ")

    expect(ended(new Map([[L2_WETH, "ETH"]]))).toBe(
      fmt(copy.bridge.sentToEthereum, { amount: figure }),
    )
  })

  it("counts an unwrap in the ether it pays until the assets are read, never as dollars", () => {
    expect(ended()).toBe(fmt(copy.bridge.sentToEthereum, { amount: ["0.25", "ETH"].join(" ") }))
  })
})

describe("a deposit on its way to an investing asset", () => {
  const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
  const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
  const SINCE = 1_797_000_000_000
  const grid = { l1GenesisTime: 0, slotDuration: 1 }
  const units = new Map([[WETH.toLowerCase(), "ETH"]])
  const live = (clock?: { grid: typeof grid; now: number }, token = WETH) =>
    notificationText(
      {
        about: {
          kind: "bridgeLive",
          item: {
            kind: "bridge.sipaDeposit",
            record: {
              phase: "sweeping",
              amountAtomic: `${10n ** 17n * 5n}`,
              tokenAddress: NATIVE,
              rowToken: token,
              tokenSymbol: "ETH",
              tokenDecimals: 18,
              startTime: SINCE,
            },
          },
          migration: false,
        } as unknown as NotificationEntry["about"],
      },
      undefined,
      undefined,
      units,
      clock,
    ).description
  const ether = assetFigure(10n ** 17n * 5n, 18, "ETH")
  const line = (amount: string, label: string) => fmt(copy.bridge.live, { amount, label })

  it("names Investments and when it arrives while that is ahead", () => {
    const time = formatTimeLabel(arrivalAt(grid, SINCE))
    expect(live({ grid, now: SINCE })).toBe(
      line(ether, fmt(copy.bridge.arrivesInvestments, { time })),
    )
  })

  it.each([
    ["the slot grid is unread", undefined],
    ["the time has passed", { grid, now: SINCE + 86_400_000 }],
  ])("names Investments alone while %s", (_, clock) => {
    expect(live(clock)).toBe(line(ether, copy.bridge.arrivesInvestmentsSoon))
  })

  it("gives a deposit that lands in Wallet its phase's live words", () => {
    expect(live({ grid, now: SINCE }, "0x6B175474E89094C44Da98b954EedeAC495271d0F")).toBe(
      line(ether, DEPOSIT_PHASE_COPY.sweeping.live!),
    )
  })
})
