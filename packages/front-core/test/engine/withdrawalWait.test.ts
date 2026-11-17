// @vitest-environment node
/**
 * The wait an in-flight withdrawal names per phase: deducted or not, who can release it, whose
 * transaction is outstanding, and whether the release pays a swap escrow first. A cash-out
 * visitor's wait promises the release only once the burn is sent, and names the exit once it is late.
 */
import { predictSwapEscrow } from "@obsidion/sdk"
import type { Address, Hex } from "viem"
import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"
import { releaseWait, withdrawalWait } from "../../src/engine/withdrawalWait"

const NOW = 1_800_000_000_000
const HOUR = 60 * 60 * 1000
const L2_TX = `0x${"0a".repeat(32)}` as Hex
const OWN_TX = `0x${"0b".repeat(32)}` as Hex

const RECIPIENT = `0x${"dd".repeat(20)}` as Address
const FACTORY = `0x${"fa".repeat(20)}` as Address
const NONCE = `0x${"77".repeat(32)}` as Hex
const COMMITMENT = `0x${"5a".repeat(32)}` as Hex
/** The legacy escrow the swap records below commit to. */
const ESCROW = predictSwapEscrow(FACTORY, {
  layout: "legacy",
  args: {
    route: 0,
    recipient: RECIPIENT,
    recoveryCommitment: COMMITMENT,
    relayerTip: 5n * 10n ** 18n,
    nonce: NONCE,
  },
})

const record = (patch: Partial<WithdrawalRecord> = {}): WithdrawalRecord => ({
  localId: "wdraw_1",
  recipient: RECIPIENT,
  recipientProvenance: "saved-recipient",
  amount: "210",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "submitting",
  startTime: NOW - 60_000,
  phaseEnteredAt: NOW - 60_000,
  ...patch,
})
/** Past the delay threshold, so the manual release is on offer. */
const late = (patch: Partial<WithdrawalRecord>) =>
  record({ startTime: NOW - 5 * HOUR, phaseEnteredAt: NOW - 4 * HOUR, ...patch })
const swap = (patch: Partial<WithdrawalRecord>) =>
  record({
    l2TxHash: L2_TX,
    swapOutput: "USDC",
    swapEscrow: ESCROW,
    swapEscrowFactory: FACTORY,
    swapNonce: NONCE,
    swapRecoveryCommitment: COMMITMENT,
    swapRelayerTip: "5000000000000000000",
    ...patch,
  })

describe("withdrawalWait", () => {
  it.each([
    ["the proof before the burn has a hash", record(), { kind: "proving" }],
    ["the unmined Aztec transaction", record({ l2TxHash: L2_TX }), { kind: "submitting" }],
    [
      "the release to Ethereum once mined",
      record({ phase: "l2_mined", l2TxHash: L2_TX }),
      { kind: "releasing" },
    ],
    [
      "the same release while Ethereum proves it",
      record({ phase: "awaiting_proven", l2TxHash: L2_TX }),
      { kind: "releasing" },
    ],
    [
      "a bridge-out's destination chain",
      record({
        phase: "awaiting_proven",
        l2TxHash: L2_TX,
        bridgeOut: { chainName: "Base" } as WithdrawalRecord["bridgeOut"],
      }),
      { kind: "releasing", chainName: "Base" },
    ],
    [
      "the relayer, with nothing to offer while the wait is normal",
      record({ phase: "finalizing_l1", l2TxHash: L2_TX }),
      { kind: "awaiting-relayer", selfFinalize: false },
    ],
    [
      "the relayer, and the manual send once late",
      late({ phase: "finalizing_l1", l2TxHash: L2_TX }),
      { kind: "awaiting-relayer", selfFinalize: true },
    ],
    [
      "the user's own release once one is in flight, late or not",
      late({ phase: "finalizing_l1", l2TxHash: L2_TX, finalizeTxHash: OWN_TX }),
      { kind: "awaiting-own-finalization" },
    ],
    [
      "the swap leg on a swap withdrawal's release",
      record({ phase: "finalizing_l1", l2TxHash: L2_TX, swapOutput: "ETH" }),
      { kind: "awaiting-relayer", selfFinalize: false, swappedTo: "ETH" },
    ],
    [
      "the relayer's swap while it is fresh",
      swap({ phase: "swapping", phaseEnteredAt: NOW }),
      { kind: "awaiting-swap", selfExecute: false },
    ],
    [
      "the relayer's swap, and the self-run once it has waited long enough",
      swap({ phase: "swapping", phaseEnteredAt: NOW - HOUR }),
      { kind: "awaiting-swap", selfExecute: true },
    ],
    [
      "the user's own swap once one is in flight",
      swap({ phase: "swapping", swapExecuteTxHash: OWN_TX }),
      { kind: "awaiting-own-swap" },
    ],
    ["the bridge after the swap", swap({ phase: "bridging" }), { kind: "bridging" }],
    ["a swap that cannot run", swap({ phase: "recoverable" }), { kind: "recoverable" }],
    ["a failure", record({ phase: "failed" }), { kind: "failed" }],
  ] as const)("names %s", (_, withdrawal, wait) => {
    expect(withdrawalWait(withdrawal, NOW)).toEqual(wait)
  })

  it.each(["done", "recovered"] as const)("names no wait once %s", (phase) => {
    expect(withdrawalWait(record({ phase, l2TxHash: L2_TX }), NOW)).toBeUndefined()
  })
})

describe("releaseWait", () => {
  const ETA = { seconds: 700, remaining: true }

  it.each([
    ["nothing before the burn is sent", record(), undefined, undefined],
    ["nothing once it is done", record({ phase: "done", l2TxHash: L2_TX }), undefined, undefined],
    [
      "the release on its own, with the page's timing",
      record({ phase: "awaiting_proven", l2TxHash: L2_TX, phaseEnteredAt: NOW }),
      ETA,
      { kind: "releases-on-its-own", eta: ETA },
    ],
    [
      "the release on its own into a swap",
      record({
        phase: "awaiting_proven",
        l2TxHash: L2_TX,
        phaseEnteredAt: NOW,
        swapOutput: "USDC",
      }),
      undefined,
      { kind: "releases-on-its-own", swappedTo: "USDC" },
    ],
    [
      "a delay once it runs late",
      record({ phase: "awaiting_proven", l2TxHash: L2_TX, phaseEnteredAt: NOW - 24 * HOUR }),
      undefined,
      { kind: "delayed" },
    ],
    [
      "the manual release once no relayer has sent it",
      late({ phase: "finalizing_l1", l2TxHash: L2_TX, swapOutput: "USDC" }),
      undefined,
      { kind: "release-it-yourself", swappedTo: "USDC" },
    ],
    [
      "the self-run once no relayer has run the swap",
      swap({ phase: "swapping", phaseEnteredAt: NOW - HOUR }),
      undefined,
      { kind: "swap-it-yourself" },
    ],
    ["the recovery exit", swap({ phase: "recoverable" }), undefined, { kind: "recoverable" }],
  ] as const)("names %s", (_, withdrawal, eta, wait) => {
    expect(releaseWait(withdrawal, NOW, eta)).toEqual(wait)
  })
})
