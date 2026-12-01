import type { NotificationEntry, TokenTransaction } from "@obsidion/front-core/headless"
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
