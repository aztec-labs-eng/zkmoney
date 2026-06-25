import { describe, expect, it, vi } from "vitest"
import type { DepositRecord, WithdrawalRecord } from "@obsidion/front-core"

vi.mock("../../../src/utils/explorer", () => ({
  l1ExplorerTxUrl: (hash: string) => `https://l1.example/tx/${hash}`,
  l2ExplorerTxEffectsBase: () => "https://l2.example/tx/",
}))

import { buildBridgeTxDetailDTO } from "../../../src/platform/bridge/txDetail"
import { enrichTxDetailWithContact, isRealWalletLabel } from "../../../src/platform/bridge/txDetailContact"
import type { ContactRow } from "../../../src/hooks/useContactsDirectory"

const WALLET_ADDR = "0x0000000000000000000000000000000000000002"

// A funded deposit from an unrecognized wallet → the record only carries the
// "External Wallet" placeholder, so the saved label has to come from contacts.
const deposit: DepositRecord = {
  depositAddress: "0x0000000000000000000000000000000000000001",
  l1TxHash: "0x".concat("1".repeat(64)),
  l1ChainId: 11155111,
  amount: "200.00",
  tokenSymbol: "USDC",
  walletAddress: WALLET_ADDR,
  walletName: "External Wallet",
  walletProvider: "unknown",
  phase: "done",
  startTime: Date.UTC(2026, 1, 15, 11, 15),
}

const withdrawal: WithdrawalRecord = {
  localId: "withdrawal-1",
  l2TxHash: "0x".concat("4".repeat(64)),
  blockNumber: 123,
  recipient: WALLET_ADDR,
  recipientAlias: "Rainbow",
  recipientProvenance: "deposit-attested",
  amount: "125.00",
  rawAmount: "125000000",
  tokenSymbol: "USDC",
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
  it("overrides the deposit counterparty + Account row with the saved L1 label, keeping Provider", () => {
    const dto = buildBridgeTxDetailDTO({ kind: "deposit", record: deposit })
    expect(dto.counterparty).toBe("External Wallet") // baseline derived from the record

    const enriched = enrichTxDetailWithContact(dto, WALLET_ADDR, directoryWith([labeledRow]))

    expect(enriched.counterparty).toBe("My cold wallet")
    const account = enriched.infoRows?.find((r) => r.label === "Account")
    expect(account?.value).toBe("My cold wallet")
    // The "Provider" row keeps the wallet-app name (unchanged by the override).
    const provider = enriched.infoRows?.find((r) => r.label === "Provider")
    expect(provider?.value).toBe("External Wallet")
    // The contact card is still attached for the tappable hero → chat.
    expect(enriched.contact?.name).toBe("My cold wallet")
  })

  it("does NOT override when the resolved contact has only the placeholder name", () => {
    const dto = buildBridgeTxDetailDTO({ kind: "deposit", record: deposit })
    const enriched = enrichTxDetailWithContact(
      dto,
      WALLET_ADDR,
      directoryWith([{ ...labeledRow, name: "External Wallet" }]),
    )
    expect(enriched.counterparty).toBe("External Wallet")
  })

  it("leaves the deposit DTO unchanged when no contact resolves", () => {
    const dto = buildBridgeTxDetailDTO({ kind: "deposit", record: deposit })
    const enriched = enrichTxDetailWithContact(dto, WALLET_ADDR, directoryWith([]))
    expect(enriched.counterparty).toBe("External Wallet")
    expect(enriched.contact).toBeUndefined()
  })

  it("short-circuits enrichment for a zero-address (mint) counterparty — no stale contact re-attaches", () => {
    const ZERO = "0x0000000000000000000000000000000000000000"
    const mintDeposit: DepositRecord = { ...deposit, fundingFromAddress: ZERO, walletAddress: ZERO }
    const dto = buildBridgeTxDetailDTO({ kind: "deposit", record: mintDeposit })
    expect(dto.counterparty).toBe("Faucet") // labelled by buildDepositDetail

    // A stale zero-address "External Wallet" contact must NOT re-pollute the hero.
    const staleZeroContact: ContactRow = {
      ...labeledRow,
      id: `l1:unknown:${ZERO}`,
      name: "External Wallet",
      address: ZERO,
    }
    const enriched = enrichTxDetailWithContact(dto, ZERO, directoryWith([staleZeroContact]))

    expect(enriched.counterparty).toBe("Faucet")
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
