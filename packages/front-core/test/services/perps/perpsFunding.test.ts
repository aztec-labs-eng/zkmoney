// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  HYPERCORE_ACCOUNT_ACTIVATION_FEE,
  type CctpBridgeDestination,
} from "@oxide/oxide-client/withdraw_escrows/cctp_bridge.js"

const h = vi.hoisted(() => ({ quoteCctpEscrowTip: vi.fn(), readPlainWithdrawalFee: vi.fn() }))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  quoteCctpEscrowTip: h.quoteCctpEscrowTip,
  readPlainWithdrawalFee: h.readPlainWithdrawalFee,
}))

import {
  CCTP_HYPEREVM_DOMAIN,
  CctpBridgeRoute,
  WITHDRAW_RELAYER_TIP,
  predictCctpBridgeEscrowAddressLocally,
} from "@obsidion/sdk"
import {
  buildPerpsFunding,
  quotePerpsFunding,
  type PerpsFundingDeployment,
} from "../../../src/core/services/perps/perpsFunding"
import {
  deriveCctpEscrowRecoverySalt,
  deriveHyperliquidKey,
} from "../../../src/oxide/oxideAccountKeys"

const DAI = 10n ** 18n
const ACCOUNT = `0x${"4c".repeat(20)}` as Address
const deployment: PerpsFundingDeployment = {
  portal: `0x${"0a".repeat(20)}`,
  dai: `0x${"da".repeat(20)}`,
  plainWithdrawalExecutor: `0x${"e0".repeat(20)}`,
  cctpBridgeEscrowFactory: `0x${"fc".repeat(20)}`,
  operationExecutor: `0x${"0e".repeat(20)}`,
  withdrawalSubsidy: `0x${"5b".repeat(20)}`,
}
const newAccount: CctpBridgeDestination = {
  name: "HyperCore",
  domain: CCTP_HYPEREVM_DOMAIN,
  route: CctpBridgeRoute.HyperCoreSpot,
  minReceived: 1_000_000n,
  deliveryFee: HYPERCORE_ACCOUNT_ACTIVATION_FEE,
}
const fees = [
  {
    finalityThreshold: 1000,
    minimumFee: 1,
    forwardFee: { low: 100_000n, med: 150_000n, high: 200_000n },
  },
]
const farSide = { destination: vi.fn(async () => newAccount), fees: vi.fn(async () => fees) }

beforeEach(() => {
  h.quoteCctpEscrowTip.mockReset().mockResolvedValue({ relayerTip: 3n * DAI })
  h.readPlainWithdrawalFee.mockReset().mockResolvedValue(DAI / 10n)
})

const quote = (amount: bigint) =>
  quotePerpsFunding({ l1: {} as never, deployment, farSide }, { account: ACCOUNT, amount })

describe("quotePerpsFunding", () => {
  it("prices the release, the escrow run and Circle's fees, with the new account's activation fee", async () => {
    const quoted = await quote(100n * DAI)

    const escrowFunding = 100n * DAI - DAI / 10n - WITHDRAW_RELAYER_TIP
    expect(h.quoteCctpEscrowTip.mock.calls[0]![2]).toMatchObject({
      route: CctpBridgeRoute.HyperCoreSpot,
      destinationDomain: CCTP_HYPEREVM_DOMAIN,
      recipient: ACCOUNT,
      escrowFunding,
    })
    // 1 bp of the burn at the peg, plus the high forwarding fee.
    const burn = (escrowFunding - 3n * DAI) / 10n ** 12n
    expect(quoted.maxFee).toBe((burn + 9_999n) / 10_000n + 200_000n)
    const floor = ((escrowFunding - 3n * DAI) * 9_900n) / 10_000n / 10n ** 12n
    expect(quoted.minReceived).toBe(floor - quoted.maxFee - HYPERCORE_ACCOUNT_ACTIVATION_FEE)
    expect(quoted).toMatchObject({
      account: ACCOUNT,
      amount: 100n * DAI,
      withdrawalFee: DAI / 10n,
      releaseTip: WITHDRAW_RELAYER_TIP,
      escrowTip: 3n * DAI,
      destination: newAccount,
    })
  })

  it("refuses an amount that would not deliver Hyperliquid's minimum", async () => {
    await expect(quote(5n * DAI)).rejects.toThrow(/needs at least/)
  })
})

describe("buildPerpsFunding", () => {
  const broadcaster = {
    methods: new Proxy(
      {},
      {
        get:
          (_target, method) =>
          (...args: unknown[]) => ({ method, args }),
      },
    ),
  } as never
  const masterSecret = new Fr(7n)
  const recoveryAccount = `0x${"ac".repeat(20)}` as Address

  it("burns to the escrow its HyperCore args derive, recoverable from the master secret", async () => {
    const quoted = await quote(100n * DAI)
    const built = buildPerpsFunding(
      {
        broadcaster,
        deployment,
        masterSecret,
        from: AztecAddress.fromBigIntUnsafe(9n),
        recoveryAccount,
      },
      quoted,
    )

    const { cctp } = built.escrowOptions
    expect(cctp).toMatchObject({
      route: CctpBridgeRoute.HyperCoreSpot,
      destinationDomain: CCTP_HYPEREVM_DOMAIN,
      recipient: ACCOUNT,
      maxFee: quoted.maxFee,
      relayerTip: 3n * DAI,
      factory: deployment.cctpBridgeEscrowFactory,
    })
    expect(predictCctpBridgeEscrowAddressLocally(cctp!.factory, cctp!).toLowerCase()).toBe(
      built.escrow.toLowerCase(),
    )
    const salt = deriveCctpEscrowRecoverySalt(masterSecret, cctp!.nonce)
    expect(cctp!.recoveryCommitment).toBe(
      deriveRecoveryCommitment(salt, EthAddress.fromString(recoveryAccount)).toString(),
    )
    expect(built.cctpBridge).toEqual({
      route: CctpBridgeRoute.HyperCoreSpot,
      destinationDomain: CCTP_HYPEREVM_DOMAIN,
      recipient: cctp!.recipient,
      minFinalityThreshold: cctp!.minFinalityThreshold,
      maxFee: quoted.maxFee.toString(),
      factory: deployment.cctpBridgeEscrowFactory,
      recoveryCommitment: cctp!.recoveryCommitment,
      relayerTip: (3n * DAI).toString(),
      nonce: cctp!.nonce,
    })
  })
})

describe("deriveHyperliquidKey", () => {
  it("derives one key per account index, the same from the same secret", () => {
    const secret = new Fr(42n)
    expect(deriveHyperliquidKey(secret, 0).address).toBe(
      deriveHyperliquidKey(new Fr(42n), 0).address,
    )
    expect(deriveHyperliquidKey(secret, 1).address).not.toBe(
      deriveHyperliquidKey(secret, 0).address,
    )
    expect(() => deriveHyperliquidKey(secret, -1)).toThrow("index")
  })
})
