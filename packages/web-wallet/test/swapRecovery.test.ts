/**
 * The web side of the swap escrow exits: who is offered them and on what grounds, and how each is
 * wired — the channel it signs over, the address it pays, the secret the recovery derives from.
 * The calls, the key check and the store write belong to front-core's `runSwapEscrowExecute` /
 * `runSwapEscrowRecovery` and are covered there — here they are fakes, so what these tests assert
 * is the wiring.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import type { WithdrawalRecord } from "@obsidion/front-core"

const RECIPIENT = `0x${"dd".repeat(20)}` as Address
const TYPED = `0x${"55".repeat(20)}` as Address
const WALLET = `0x${"44".repeat(20)}` as Address
const TOKEN = `0x${"22".repeat(20)}` as Address
const HASH = `0x${"ab".repeat(32)}` as Hex
const SECRET = { toString: () => `0x${"11".repeat(32)}` }

const h = vi.hoisted(() => ({
  runSwapEscrowExecute: vi.fn(),
  runSwapEscrowRecovery: vi.fn(),
  injectedWalletChannel: vi.fn(),
  desktopBridgeChannel: vi.fn(),
  getSecretKey: vi.fn(),
  bridgeActive: { current: false },
}))

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  runSwapEscrowExecute: h.runSwapEscrowExecute,
  runSwapEscrowRecovery: h.runSwapEscrowRecovery,
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  L1SwapEscrowReader: class {
    constructor(public client: unknown, public config: unknown) {}
  },
}))
vi.mock("../src/features/deposit/sipaRecovery", () => ({
  injectedWalletChannel: h.injectedWalletChannel,
  desktopBridgeChannel: h.desktopBridgeChannel,
}))
vi.mock("../src/platform/desktopBridge", () => ({
  isDesktopL1SubmitActive: () => h.bridgeActive.current,
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: h.getSecretKey }),
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 11155111 }),
}))
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => ({ token: TOKEN }),
  l1PublicClient: () => ({ kind: "public-client" }),
}))
vi.mock("../src/features/withdraw/withdrawGateway", () => ({
  getWithdrawalStore: () => ({ kind: "store" }),
}))

const { executeSwapWithdrawal, recoverSwapWithdrawal, swapExitReasonFor } = await import(
  "../src/features/withdraw/swapRecovery"
)
const { SWAP_STUCK_THRESHOLD_MS } = await import("@obsidion/front-core")

const NOW = 1_700_000_000_000

const record = (patch: Partial<WithdrawalRecord> = {}): WithdrawalRecord => ({
  localId: "wdraw_1",
  recipient: RECIPIENT,
  recipientProvenance: "saved-recipient",
  amount: "210",
  tokenSymbol: "DAI",
  phase: "swapping",
  startTime: NOW - SWAP_STUCK_THRESHOLD_MS,
  phaseEnteredAt: NOW - SWAP_STUCK_THRESHOLD_MS,
  l2TxHash: `0x${"0a".repeat(32)}` as Hex,
  swapOutput: "USDC",
  swapEscrow: `0x${"e5".repeat(20)}` as Address,
  swapEscrowFactory: `0x${"fa".repeat(20)}` as Address,
  swapNonce: `0x${"77".repeat(32)}` as Hex,
  swapRecoveryAddress: `0x${"5a".repeat(20)}` as Address,
  swapRelayerTip: "5000000000000000000",
  ...patch,
})

beforeEach(() => {
  h.runSwapEscrowExecute.mockReset().mockResolvedValue(HASH)
  h.runSwapEscrowRecovery.mockReset().mockResolvedValue(HASH)
  h.injectedWalletChannel.mockReset().mockResolvedValue({ target: WALLET, kind: "injected" })
  h.desktopBridgeChannel.mockReset().mockReturnValue({ target: TYPED, kind: "bridge" })
  h.getSecretKey.mockReset().mockResolvedValue(SECRET)
  h.bridgeActive.current = false
})

describe("swapExitReasonFor", () => {
  it("always offers recovery to an escrow whose route cannot fill", () => {
    expect(swapExitReasonFor(record({ phase: "recoverable", phaseEnteredAt: NOW }), NOW)).toBe(
      "unswappable",
    )
  })

  it("offers a swapping escrow the self-run only once it has waited out the relayer", () => {
    expect(swapExitReasonFor(record(), NOW)).toBe("stuck")
    expect(swapExitReasonFor(record({ phaseEnteredAt: NOW - 1 }), NOW)).toBeNull()
  })

  it("offers nothing once a transaction of the user's own is in flight", () => {
    expect(swapExitReasonFor(record({ swapExecuteTxHash: HASH }), NOW)).toBeNull()
    expect(
      swapExitReasonFor(record({ phase: "recoverable", recoveryTxHash: HASH }), NOW),
    ).toBeNull()
  })

  it("offers nothing to a record that cannot rebuild its escrow args", () => {
    expect(swapExitReasonFor(record({ swapRecoveryAddress: undefined }), NOW)).toBeNull()
    expect(
      swapExitReasonFor(record({ phase: "recoverable", swapNonce: undefined }), NOW),
    ).toBeNull()
  })

  it("offers nothing to a direct withdrawal or a released one", () => {
    expect(swapExitReasonFor(record({ swapOutput: undefined }), NOW)).toBeNull()
    expect(swapExitReasonFor(record({ phase: "done" }), NOW)).toBeNull()
    expect(swapExitReasonFor(record({ phase: "finalizing_l1" }), NOW)).toBeNull()
  })
})

describe("executeSwapWithdrawal", () => {
  it("signs over the injected wallet and hands the runner the escrow reader and store", async () => {
    await expect(executeSwapWithdrawal(record(), { from: WALLET })).resolves.toBe(HASH)
    expect(h.injectedWalletChannel).toHaveBeenCalledWith(
      expect.objectContaining({ l1ChainId: 11155111 }),
      expect.objectContaining({ from: WALLET }),
    )
    const deps = h.runSwapEscrowExecute.mock.calls[0]![0] as Record<string, unknown>
    expect(deps.channel).toEqual(expect.objectContaining({ kind: "injected" }))
    expect(deps.reader).toEqual(expect.objectContaining({ config: { dai: TOKEN } }))
    expect(deps.store).toEqual({ kind: "store" })
    expect(deps.record).toEqual(record())
  })

  it("in the desktop launcher shows the helper page the recipient, who the swap pays", async () => {
    h.bridgeActive.current = true
    await executeSwapWithdrawal(record())
    expect(h.desktopBridgeChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: RECIPIENT,
        display: expect.objectContaining({
          lines: expect.arrayContaining([["Recipient", RECIPIENT]]),
        }),
      }),
    )
    expect(h.injectedWalletChannel).not.toHaveBeenCalled()
  })
})

describe("recoverSwapWithdrawal", () => {
  it("pays the withdrawal's own recipient by default, signing with the passkey secret", async () => {
    await expect(recoverSwapWithdrawal(record(), { from: WALLET })).resolves.toBe(HASH)
    expect(h.runSwapEscrowRecovery).toHaveBeenCalledWith(
      expect.objectContaining({
        target: RECIPIENT,
        dai: TOKEN,
        chainId: 11155111,
        masterSecret: SECRET,
        channel: expect.objectContaining({ kind: "injected" }),
      }),
    )
  })

  it("pays a typed destination instead when one is given", async () => {
    await recoverSwapWithdrawal(record(), { destination: TYPED })
    expect(h.runSwapEscrowRecovery).toHaveBeenCalledWith(expect.objectContaining({ target: TYPED }))
  })

  it("in the desktop launcher shows the helper page the recovered-to address", async () => {
    h.bridgeActive.current = true
    await recoverSwapWithdrawal(record(), { destination: TYPED })
    expect(h.desktopBridgeChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: TYPED,
        display: expect.objectContaining({
          lines: expect.arrayContaining([["Recovered to", TYPED]]),
        }),
      }),
    )
  })

  it("refuses a malformed destination and a locked wallet before touching a channel", async () => {
    await expect(
      recoverSwapWithdrawal(record(), { destination: "0x1234" as Address }),
    ).rejects.toThrow(/Ethereum address/)
    h.getSecretKey.mockResolvedValue(undefined)
    await expect(recoverSwapWithdrawal(record())).rejects.toThrow(/Unlock your wallet/)
    expect(h.injectedWalletChannel).not.toHaveBeenCalled()
    expect(h.runSwapEscrowRecovery).not.toHaveBeenCalled()
  })
})
