import { GasFees } from "@aztec-labs/stdlib/gas"
import { expect, it } from "vitest"
import { CLAIM_FPC_MAX_FEE_PER_GAS } from "@obsidion/core/constants"
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"

function walletAt(minFees: GasFees, policyManifest: object): ObsidionWallet {
  const info = { l1ChainId: 1, rollupVersion: 1, txsLimits: { gas: { daGas: 1e6, l2Gas: 1e7 } } }
  const node = { getPredictedMinFees: async () => [minFees], getNodeInfo: async () => info }
  const pxe = { sync: async () => {}, getSyncedBlockHeader: async () => ({}) }
  const contracts = {
    getContractRecord: async () => ({ address: undefined, meta: { policyManifest } }),
  }
  return new ObsidionWallet(pxe as never, node as never, "0xrollup", {
    contractService: () => contracts as never,
  })
}

const FEE = 10n ** 15n
const PRICED = { maxFeePerGas: FEE.toString() }
const LEGACY = {}

it.each([
  ["at its FPC's fee-per-gas", new GasFees(FEE, FEE), PRICED, false],
  ["above it in L2", new GasFees(FEE, FEE + 1n), PRICED, true],
  ["above it in DA", new GasFees(FEE + 1n, 0n), PRICED, true],
  [
    "at the default, for a manifest without a fee",
    new GasFees(0n, CLAIM_FPC_MAX_FEE_PER_GAS),
    LEGACY,
    false,
  ],
  ["above the default", new GasFees(0n, CLAIM_FPC_MAX_FEE_PER_GAS + 1n), LEGACY, true],
])("sponsoredFeesAboveCap with a min fee %s is %s", async (_, minFees, manifest, above) => {
  expect(await walletAt(minFees, manifest).sponsoredFeesAboveCap()).toBe(above)
})
