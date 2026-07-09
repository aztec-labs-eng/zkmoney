import { describe, it, expect } from "vitest"
import { deriveRecentWithdrawWallets } from "@/wallet/recentWithdrawWallets"

function contact(o: {
  address?: string
  name?: string
  provider?: string
  provenance?: "deposit-attested" | "saved-recipient"
  lastUsedAt?: number
  walletName?: string
  walletImageUrl?: string
  avatarUrl?: string
  replacedAddresses?: string[]
  deletedAt?: number
  noWallet?: boolean
}) {
  return {
    address: o.address ?? "0xC1",
    name: o.name ?? "Alice",
    avatar: o.avatarUrl ? { type: "image" as const, url: o.avatarUrl } : undefined,
    l1Wallet: o.noWallet
      ? undefined
      : {
          provider: o.provider ?? "rainbow",
          provenance: o.provenance ?? "saved-recipient",
          lastUsedAt: o.lastUsedAt,
          walletName: o.walletName,
          imageUrl: o.walletImageUrl,
          replacedAddresses: o.replacedAddresses,
          deletedAt: o.deletedAt,
        },
  }
}

function deposit(o: {
  walletAddress?: string
  walletProvider?: string
  walletName?: string
  walletImageUrl?: string
  startTime?: number
}) {
  return {
    walletAddress: "walletAddress" in o ? o.walletAddress : "0xD1",
    walletProvider: o.walletProvider ?? "metamask",
    walletName: o.walletName ?? "MM",
    walletImageUrl: o.walletImageUrl,
    startTime: o.startTime ?? 200,
  }
}

describe("deriveRecentWithdrawWallets", () => {
  it("returns [] for no sources", () => {
    expect(deriveRecentWithdrawWallets([], [])).toEqual([])
  })

  it("maps a saved L1 contact, defaulting provenance + provider", () => {
    const [w] = deriveRecentWithdrawWallets([contact({ noWallet: true })], [])
    expect(w).toEqual({
      id: "unknown:0xc1",
      address: "0xC1",
      provider: "unknown",
      alias: "Alice",
      imageUrl: undefined,
      provenance: "saved-recipient",
    })
  })

  it("carries the wallet provider on every row", () => {
    const out = deriveRecentWithdrawWallets(
      [contact({ provider: "rainbow" })],
      [deposit({ walletProvider: "metamask" })],
    )
    expect(out.map((w) => w.provider).sort()).toEqual(["metamask", "rainbow"])
  })

  it("keys on provider:address and carries the wallet's provenance", () => {
    const [w] = deriveRecentWithdrawWallets(
      [contact({ provider: "rainbow", provenance: "deposit-attested" })],
      [],
    )
    expect(w.id).toBe("rainbow:0xc1")
    expect(w.provenance).toBe("deposit-attested")
  })

  it("marks a SIPA-attested deposit wallet as deposit-attested", () => {
    const [w] = deriveRecentWithdrawWallets([], [deposit({ walletName: "Ledger" })])
    expect(w).toMatchObject({
      id: "metamask:0xd1",
      alias: "Ledger",
      provenance: "deposit-attested",
    })
  })

  it("a newer same-key deposit overrides an older contact", () => {
    const out = deriveRecentWithdrawWallets(
      [contact({ address: "0xAA", provider: "rainbow", lastUsedAt: 100, name: "Old" })],
      [
        deposit({
          walletAddress: "0xAA",
          walletProvider: "rainbow",
          walletName: "New",
          startTime: 200,
        }),
      ],
    )
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ alias: "New", provenance: "deposit-attested" })
  })

  it("keeps the contact when the same-key deposit is older", () => {
    const out = deriveRecentWithdrawWallets(
      [contact({ address: "0xAA", provider: "rainbow", lastUsedAt: 300, name: "Fresh" })],
      [deposit({ walletAddress: "0xAA", walletProvider: "rainbow", startTime: 100 })],
    )
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ alias: "Fresh", provenance: "saved-recipient" })
  })

  it("sorts newest-first and caps at 5", () => {
    const deposits = Array.from({ length: 7 }, (_, i) =>
      deposit({ walletAddress: `0x${i}`, walletProvider: "p", startTime: i * 10 }),
    )
    const out = deriveRecentWithdrawWallets([], deposits)
    expect(out).toHaveLength(5)
    expect(out[0].id).toBe("p:0x6") // startTime 60, highest
    expect(out[4].id).toBe("p:0x2") // startTime 20, 5th
  })

  it("skips entries with no address", () => {
    const out = deriveRecentWithdrawWallets(
      [contact({ address: "" })],
      [deposit({ walletAddress: undefined })],
    )
    expect(out).toEqual([])
  })

  it("suppresses deposit echoes of an edited-away address", () => {
    // Contact edited 0xAA → 0xBB; the immutable deposit record still carries
    // 0xAA and must not resurrect it as a ghost row.
    const out = deriveRecentWithdrawWallets(
      [contact({ address: "0xBB", provider: "rainbow", replacedAddresses: ["0xaa"] })],
      [deposit({ walletAddress: "0xAA", walletProvider: "rainbow", startTime: 999 })],
    )
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ address: "0xBB", provider: "rainbow" })
  })

  it("replaced-address suppression matches case-insensitively and across providers", () => {
    const out = deriveRecentWithdrawWallets(
      [contact({ address: "0xBB", provider: "manual", replacedAddresses: ["0xaa"] })],
      [deposit({ walletAddress: "0xAa", walletProvider: "metamask", startTime: 999 })],
    )
    expect(out).toHaveLength(1)
    expect(out[0].address).toBe("0xBB")
  })

  it("a tombstoned contact emits no row", () => {
    const out = deriveRecentWithdrawWallets(
      [contact({ address: "0xAA", provider: "rainbow", deletedAt: 500 })],
      [],
    )
    expect(out).toEqual([])
  })

  it("suppresses deposit echoes at or before the removal, case-insensitively across providers", () => {
    const out = deriveRecentWithdrawWallets(
      [contact({ address: "0xAa", provider: "rainbow", deletedAt: 500 })],
      [
        deposit({ walletAddress: "0xaA", walletProvider: "metamask", startTime: 400 }),
        deposit({ walletAddress: "0xAA", walletProvider: "rainbow", startTime: 500 }),
      ],
    )
    expect(out).toEqual([])
  })

  it("a deposit newer than the removal revives the wallet", () => {
    const out = deriveRecentWithdrawWallets(
      [contact({ address: "0xAA", provider: "rainbow", deletedAt: 500 })],
      [
        deposit({
          walletAddress: "0xAA",
          walletProvider: "rainbow",
          walletName: "Back",
          startTime: 501,
        }),
      ],
    )
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ address: "0xAA", alias: "Back", provenance: "deposit-attested" })
  })
})
