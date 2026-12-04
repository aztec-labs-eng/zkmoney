import type {
  NotificationEntry,
  SipaDeposit,
  TokenTransaction,
  WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { notificationText } from "@obsidion/wallet-features/flows/notifications/notificationText"
import { describe, expect, it } from "vitest"
import { notificationItem } from "../src/app/notifications"

const HASH = `0x${"ab".repeat(32)}`

const receive = (target: NotificationEntry["target"]): NotificationEntry => ({
  id: `transfer:receive:${HASH}`,
  about: {
    kind: "receive",
    tx: {
      amountAtomic: 25n * 10n ** 18n,
      token: { decimals: 18 },
      from: "leo",
    } as TokenTransaction,
  },
  timestampMs: 1_700_000_000_000,
  severity: "success",
  icon: "arrow.down.left",
  pending: false,
  read: false,
  firstSeenAt: 1_700_000_000_000,
  target,
})

describe("notificationItem", () => {
  it("words an entry as the web's bell does, and names the transaction its row opens", () => {
    const entry = receive({ type: "transfer.txDetail", txHash: HASH })
    expect(notificationItem(entry)).toEqual({
      id: entry.id,
      ...notificationText(entry),
      ts: entry.timestampMs,
      severity: "success",
      icon: "arrow.down.left",
      pending: false,
      read: false,
      txHash: HASH,
    })
  })

  it("names a withdrawal's L2 transaction", () => {
    const target = {
      type: "bridge.txDetail",
      bridgeKind: "withdrawal",
      sourceId: "w1",
      l2TxHash: HASH,
    } as const
    expect(notificationItem(receive(target)).txHash).toBe(HASH)
  })

  it("names no transaction for an entry that opens none", () => {
    expect(notificationItem(receive({ type: "migration.run" }))).not.toHaveProperty("txHash")
  })
})

describe("a bridge entry on its way", () => {
  const live = (about: NotificationEntry["about"]): NotificationEntry => ({
    ...receive({ type: "migration.run" }),
    id: "bridge:live",
    about,
  })
  const withdrawal = {
    localId: "w1",
    phase: "l2_mined",
    amount: "25",
    startTime: 0,
  } as unknown as WithdrawalRecord

  it("leads a withdrawal's words with its figure signed -, as it takes from the balance", () => {
    const entry = live({
      kind: "bridgeLive",
      item: { kind: "bridge.withdrawal", record: withdrawal },
      migration: false,
    })
    const { description } = notificationItem(entry)
    expect(description).toBe(`-${notificationText(entry).description}`)
    expect(description).toMatch(/^-\$25/)
  })

  it("leads a deposit's words with its figure signed +, as it adds to the balance", () => {
    const record = {
      phase: "sweeping",
      amount: "5",
      fee: "500000000000000000",
      tokenDecimals: 18,
      tokenAddress: `0x${"cd".repeat(20)}`,
      walletAddress: `0x${"ef".repeat(20)}`,
    } as unknown as SipaDeposit
    const entry = live({
      kind: "bridgeLive",
      item: { kind: "bridge.sipaDeposit", record },
      migration: false,
    })
    const { description } = notificationItem(entry)
    expect(description).toBe(`+${notificationText(entry).description}`)
    expect(description).toMatch(/^\+\$4\.5/)
  })

  it("keeps the web's words for an upgrade and a Savings move", () => {
    for (const about of [
      {
        kind: "bridgeLive",
        item: { kind: "bridge.withdrawal", record: withdrawal },
        migration: true,
      },
      {
        kind: "bridgeLive",
        item: { kind: "bridge.withdrawal", record: withdrawal },
        migration: false,
        move: { direction: "out" },
      },
    ] as NotificationEntry["about"][]) {
      const entry = live(about)
      expect(notificationItem(entry).description).toBe(notificationText(entry).description)
    }
  })
})
