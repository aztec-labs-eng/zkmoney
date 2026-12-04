import { GasFees } from "@aztec-labs/stdlib/gas"
import { expect, it } from "vitest"
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"

/** A wallet whose node reports `min` as its min fee, `block` in its latest block, and predicts `predicted`. */
function walletAt(fees: { min: GasFees; block?: GasFees; predicted?: GasFees }): ObsidionWallet {
  const info = { l1ChainId: 1, rollupVersion: 1, txsLimits: { gas: { daGas: 1e6, l2Gas: 1e7 } } }
  const node = {
    getCurrentMinFees: async () => fees.min,
    getBlockData: async () =>
      fees.block && { header: { globalVariables: { gasFees: fees.block } } },
    getPredictedMinFees: async () => [fees.predicted ?? fees.min],
    getNodeInfo: async () => info,
  }
  const pxe = { sync: async () => {}, getSyncedBlockHeader: async () => ({}) }
  return new ObsidionWallet(pxe as never, node as never, "0xrollup")
}

const CAP = 10n ** 15n

it.each([
  ["the node's min fee is at the FPC's fee-per-gas", false, { min: new GasFees(CAP, CAP) }],
  ["the node's min fee is above it in L2", true, { min: new GasFees(CAP, CAP + 1n) }],
  ["the node's min fee is above it in DA", true, { min: new GasFees(CAP + 1n, 0n) }],
  [
    "the latest block's fee is above it",
    true,
    { min: new GasFees(0n, CAP), block: new GasFees(0n, CAP + 1n) },
  ],
  [
    "only a predicted fee is above it",
    false,
    { min: new GasFees(0n, CAP), predicted: new GasFees(0n, CAP * 2n) },
  ],
])("sponsoredFeesAboveCap when %s is %s", async (_, above, fees) => {
  expect(await walletAt(fees).sponsoredFeesAboveCap(CAP)).toBe(above)
})
