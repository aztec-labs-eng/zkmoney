import { describe, expect, it, vi } from "vitest"
import type { SIPADepositRecord, WithdrawalRecord } from "@obsidion/front-core"

vi.mock("../../../src/utils/explorer", () => ({
  l1ExplorerTxUrl: (hash: string) => `https://l1.example/tx/${hash}`,
  l2ExplorerTxUrl: (hash: string) => `https://l2.example/tx/${hash}`,
}))

import { buildBridgeTxDetailDTO } from "../../../src/platform/bridge/txDetail"
import {
  enrichTxDetailWithContact,
  isRealWalletLabel,
} from "../../../src/platform/bridge/txDetailContact"
import type { ContactRow } from "../../../src/hooks/useContactsDirectory"

const WALLET_ADDR = "0x0000000000000000000000000000000000000002"

// A funded SIPA deposit from an unrecognized wallet → the record only carries
// the "External Wallet" placeholder, so the saved label has to come from contacts.
const deposit: SIPADepositRecord = {
  sipaAddress: "0x0000000000000000000000000000000000000001",
  recipientL2Address: "0x" + "11".repeat(32),
  messageSecret: "0x" + "22".repeat(32),
  recipientHash: "0x" + "33".repeat(32),
  recoveryAddress: "0x0000000000000000000000000000000000000009",
  l1ChainId: 11155111,
  amount: "200.00",
  tokenSymbol: "DAI",
  walletAddress: WALLET_ADDR,
  walletName: "External Wallet",
  walletProvider: "unknown",
  phase: "claimed",
  startTime: Date.UTC(2026, 1, 15, 11, 15),
} as SIPADepositRecord

const withdrawal: WithdrawalRecord = {
  localId: "withdrawal-1",
  l2TxHash: "0x".concat("4".repeat(64)),
  blockNumber: 123,
  recipient: WALLET_ADDR,
  recipientAlias: "Rainbow",
  recipientProvenance: "deposit-attested",
  amount: "125.00",
  rawAmount: "125000000",
  tokenSymbol: "DAI",
  phase: "done",
  startTime: Date.UTC(2026, 1, 15, 11, 15),
  walletProvider: "rainbow",
}

const labeledRow: ContactRow = {
  id: `l1:rainbow:${WALLET_ADDR.toLowerCase()}`,
  name: "My cold wallet",
  tag: "0x0000...0002",
  address: WALLET_ADDR,
  addressKind: "ethereum-l1",
  provider: "rainbow",
  provenance: "saved-recipient",
}

const directoryWith = (rows: ContactRow[]) => ({ contacts: rows, lookup: () => undefined })

describe("isRealWalletLabel", () => {
  it("treats a user label as real and the placeholder / empty as not", () => {
    expect(isRealWalletLabel("My cold wallet")).toBe(true)
    expect(isRealWalletLabel("Rainbow")).toBe(true)
    expect(isRealWalletLabel("External Wallet")).toBe(false)
    expect(isRealWalletLabel("  External Wallet  ")).toBe(false)
    expect(isRealWalletLabel("")).toBe(false)
    expect(isRealWalletLabel("   ")).toBe(false)
    expect(isRealWalletLabel(undefined)).toBe(false)
  })
})

describe("enrichTxDetailWithContact — deposit label resolution", () => {
  it("renders a labelled L1 deposit like the matching withdrawal-to-L1", () => {
    const dto = buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: deposit })
    expect(dto.counterparty).toBe("External Wallet") // baseline derived from the record

    const enriched = enrichTxDetailWithContact(dto, WALLET_ADDR, directoryWith([labeledRow]))

    expect(enriched.counterparty).toBe("My cold wallet")
    // "Account" becomes a withdrawal-style "Linked Wallet" row carrying the label.
    expect(enriched.infoRows?.some((r) => r.label === "Account")).toBe(false)
    const linked = enriched.infoRows?.find((r) => r.label === "Linked Wallet")
    expect(linked?.value).toBe("My cold wallet")
    // No "Provider" row, and the deposit-only "Status" row is dropped, so the
    // deposit reads with the same rows as a withdrawal to the same wallet.
    expect(enriched.infoRows?.some((r) => r.label === "Provider")).toBe(false)
    expect(enriched.infoRows?.some((r) => r.label === "Status")).toBe(false)
    expect(enriched.infoRows?.map((r) => r.label)).toEqual([
      "Linked Wallet",
      "Address",
      "Created on",
      "Transaction ID",
    ])
    // The contact card is still attached for the tappable hero → chat.
    expect(enriched.contact?.name).toBe("My cold wallet")
  })

  it("matches the withdrawal-to-L1 info-row layout exactly", () => {
    const depositRows = enrichTxDetailWithContact(
      buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: deposit }),
      WALLET_ADDR,
      directoryWith([labeledRow]),
    ).infoRows?.map((r) => r.label)
    const withdrawalRows = buildBridgeTxDetailDTO({
      kind: "withdrawal",
      record: withdrawal,
    }).infoRows?.map((r) => r.label)
    expect(depositRows).toEqual(withdrawalRows)
  })

  it("does NOT override when the resolved contact has only the placeholder name", () => {
    const dto = buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: deposit })
    const enriched = enrichTxDetailWithContact(
      dto,
      WALLET_ADDR,
      directoryWith([{ ...labeledRow, name: "External Wallet" }]),
    )
    expect(enriched.counterparty).toBe("External Wallet")
  })

  it("leaves the deposit DTO unchanged when no contact resolves", () => {
    const dto = buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: deposit })
    const enriched = enrichTxDetailWithContact(dto, WALLET_ADDR, directoryWith([]))
    expect(enriched.counterparty).toBe("External Wallet")
    expect(enriched.contact).toBeUndefined()
  })

  it("short-circuits enrichment for a zero-address counterparty — no stale contact re-attaches", () => {
    const ZERO = "0x0000000000000000000000000000000000000000"
    const zeroDeposit = { ...deposit, walletAddress: ZERO } as SIPADepositRecord
    const dto = buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: zeroDeposit })

    // A stale zero-address "External Wallet" contact must NOT re-pollute the hero:
    // enrichment is skipped wholesale for a zero-address counterparty.
    const staleZeroContact: ContactRow = {
      ...labeledRow,
      id: `l1:unknown:${ZERO}`,
      name: "External Wallet",
      address: ZERO,
    }
    const enriched = enrichTxDetailWithContact(dto, ZERO, directoryWith([staleZeroContact]))

    expect(enriched.counterparty).toBe(dto.counterparty)
    expect(enriched.contact).toBeUndefined()
    expect(enriched.heroSubtitleOverride).toBeUndefined()
  })

  it("does NOT apply the deposit override to a withdrawal (counterparty stays recipientAlias)", () => {
    const dto = buildBridgeTxDetailDTO({ kind: "withdrawal", record: withdrawal })
    expect(dto.counterparty).toBe("Rainbow")
    const enriched = enrichTxDetailWithContact(dto, WALLET_ADDR, directoryWith([labeledRow]))
    // The deposit-only override must not rewrite the withdrawal counterparty.
    expect(enriched.counterparty).toBe("Rainbow")
    // Contact is still attached (the Swift hero prefers contact.name for L1).
    expect(enriched.contact?.name).toBe("My cold wallet")
  })
})
