// @vitest-environment node
/** Home's fee reads poll only while a notice subscribes. */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { GasFees } from "@aztec-labs/stdlib/gas"
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import {
  KIND_BY_ANY,
  ObsidionWallet,
  buildClaimFpcPolicy,
  loadClaimFpcMaxFeePerGas,
  serializeClaimFpcPolicyManifest,
  type ContractService,
} from "@obsidion/sdk"
import { queries } from "../../../src/engine/runtime/query"
import { fixed } from "../../../src/engine/runtime/service"
import { memoryStore } from "../../../src/engine/store/store"
import { highFees } from "../../../src/engine/fees/highFees"

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The fee-per-gas the current ClaimFPC's published policy declares. */
const FPC_FEE = 10n ** 15n

/** A profile whose ClaimFPC record publishes `policyManifest`. */
function contractsPublishing(policyManifest: unknown): ContractService {
  return {
    getContractRecord: async () => ({ address: undefined, meta: { policyManifest } }),
  } as unknown as ContractService
}

async function manifestAt(maxFeePerGas: bigint) {
  const policy = await buildClaimFpcPolicy(
    [{ kind: KIND_BY_ANY, target: Fr.ZERO, selector: Fr.ZERO, max_fee: 1n }],
    maxFeePerGas,
  )
  return serializeClaimFpcPolicyManifest(
    [{ name: "registered", gate: "registration", policy }],
    maxFeePerGas,
  )
}

/** The real wallet over a node whose L2 min fee is `feePerL2Gas`, with no block yet. */
function walletAt(feePerL2Gas: bigint): ObsidionWallet {
  const info = { l1ChainId: 1, rollupVersion: 1, txsLimits: { gas: { daGas: 1e6, l2Gas: 1e7 } } }
  const node = {
    getCurrentMinFees: async () => new GasFees(0n, feePerL2Gas),
    getBlockData: async () => undefined,
    getNodeInfo: async () => info,
  }
  const pxe = { sync: async () => {}, getSyncedBlockHeader: async () => ({}) }
  return new ObsidionWallet(pxe as never, node as never, "0xrollup")
}

function feesOver(wallet: ObsidionWallet, contracts: ContractService) {
  const pace = createPace({ signalled: true })
  const fees = highFees(
    queries({ pace, visible: memoryStore(true).readonly, now: () => Date.now() }),
    { network: Network.SANDBOX, publicClient: () => ({ getGasPrice: async () => 0n }) },
    fixed("wallet", wallet),
    fixed("contractService", contracts),
  )
  return { fees, pace }
}

describe("highFees", () => {
  it("reads the fee cap on each poll while subscribed, and stops when the last subscriber leaves", async () => {
    let reads = 0
    const wallet = {
      sponsoredFeesAboveCap: async () => (reads++, true),
    } as unknown as ObsidionWallet
    const contracts = contractsPublishing(await manifestAt(FPC_FEE))
    // The first parse hashes the policy tree across many ticks; the poll counts loads, not that.
    await loadClaimFpcMaxFeePerGas(contracts)
    const { fees, pace } = feesOver(wallet, contracts)
    const cap = fees.aboveCap
    const off = cap.subscribe(() => {})
    await settle()
    pace.wake()
    await settle()
    expect([reads, cap.get()]).toEqual([2, { status: "ready", value: true, refreshing: false }])

    off()
    pace.wake()
    await settle()
    expect(reads).toBe(2)
    expect(fees.gasPrice.get()).toEqual({ status: "pending", refreshing: false })
  })

  it.each([
    ["at the current FPC's published fee", FPC_FEE, false],
    ["above it", FPC_FEE + 1n, true],
  ])("reads a network fee %s as above the cap: %s", async (_, networkFee, above) => {
    const { fees } = feesOver(walletAt(networkFee), contractsPublishing(await manifestAt(FPC_FEE)))
    await expect(fees.aboveCap.read()).resolves.toBe(above)
  })

  it("has no cap for a profile that publishes no policy manifest, as sponsorship has none", async () => {
    const { fees } = feesOver(walletAt(0n), contractsPublishing(undefined))
    await expect(fees.aboveCap.read()).rejects.toThrow("missing")
  })
})
