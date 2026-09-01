/**
 * The note typed on the pay form must reach the wire and the persisted row — for a request via
 * the XMTP announce + RequestStorage, for a send via the TransactionStorage row the rail writes
 * before proving and advances in place (a second post-settlement write could fail after funds
 * moved).
 */
import { describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  announce: vi.fn(async (_input: object) => ({ status: "sent", messageId: "m1" })),
  requestAdd: vi.fn(async (_row: object) => {}),
  addTokenTransaction: vi.fn(async (..._args: unknown[]) => {}),
  updateTransaction: vi.fn(async (..._args: unknown[]) => true),
  broadcast: vi.fn(async (_input: object) => ({ status: "sent", messageId: "m2" })),
}))

vi.mock("@obsidion/front-core", () => ({
  RequestBroadcaster: class {
    announce = h.announce
  },
  TransferBroadcaster: class {
    broadcast = h.broadcast
  },
  RequestStorage: { get: () => ({ add: h.requestAdd }) },
  TransactionStorage: {
    get: () => ({
      addTokenTransaction: h.addTokenTransaction,
      updateTransaction: h.updateTransaction,
    }),
  },
  ContactStorage: { get: () => ({}) },
  getActiveNetworkId: () => "0xrollup",
  resolveAssetConstants: () => ({ DAI: { logo: "", price: 1 } }),
}))
vi.mock("@obsidion/sdk", () => ({ nextOperationId: () => "op" }))
vi.mock("@obsidion/core/constants", () => ({
  QueueStatus: { MINING: "mining", SUCCESS: "success", FAILED: "failed" },
}))
vi.mock("@obsidion/proving-progress", () => ({
  ProvingStage: { Mining: "mining" },
  provingProgress: { on: () => {}, off: () => {} },
}))
vi.mock("@aztec/stdlib/aztec-address", () => ({
  AztecAddress: { fromStringUnsafe: (s: string) => s },
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/platform/xmtp/xmtpLifecycle", () => ({
  getXmtpSender: () => ({}),
  getXmtpUiState: () => ({}),
  xmtpUnavailableMessage: () => "unavailable",
}))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: () => {} }))
vi.mock("../src/features/onboarding/accountSetup", () => ({
  claimSponsorContext: async () => ({ subscribe: false }),
  noteSubscribed: () => {},
}))
vi.mock("../src/features/contacts/registryResolution", () => ({
  resolveTagForCommit: async () => ({
    status: "resolved",
    l2Address: "0xabc",
    xmtpAddress: "0xxmtp",
  }),
}))
vi.mock("../src/features/contacts/requestActions", () => ({
  fulfillLinkRequestById: vi.fn(),
  fulfillRequestById: vi.fn(),
}))

const { runContactPay } = await import("../src/features/contacts/contactPay")

const token = {
  fetchTokenInformation: async () => ({
    address: "0xtoken",
    name: "zkUSD",
    symbol: "zkUSD",
    decimals: 18,
  }),
  sendTokenSponsored: async () => ({ txHash: "0xhash", amount: 5n }),
}

describe("contact pay note", () => {
  it("carries a request note onto the announce and the stored row", async () => {
    await runContactPay(
      {
        mode: "request",
        deps: { tokenService: token as never },
        tag: "alice",
        senderTag: "bob",
        amountDisplay: "5",
        note: "dinner",
      },
      () => {},
    )
    expect(h.announce.mock.calls[0][0]).toMatchObject({ note: "dinner" })
    expect(h.requestAdd.mock.calls[0][0]).toMatchObject({ note: "dinner" })
  })

  it("persists a send note in the same write as the transaction row", async () => {
    await runContactPay(
      {
        mode: "send",
        deps: {
          tokenService: token as never,
          account: { makeSpendMetadataResolver: async () => () => {} } as never,
          wallet: {} as never,
          contractService: {} as never,
        },
        tag: "alice",
        senderTag: "bob",
        amountDisplay: "5",
        note: "dinner",
      },
      () => {},
    )
    const args = h.addTokenTransaction.mock.calls[0]
    expect(args[args.length - 1]).toBe("dinner")
    // Written pending, before the proof — the chat needs a bubble to advance while it runs.
    expect(args[2]).toBe("pending")
    expect(h.broadcast.mock.calls[0][0]).toMatchObject({ memo: "dinner" })
  })
})
