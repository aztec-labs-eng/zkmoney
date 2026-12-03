import { GasFees } from "@aztec-labs/stdlib/gas"
import { expect, it } from "vitest"
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"

function walletAt(minFees: GasFees): ObsidionWallet {
  const info = { l1ChainId: 1, rollupVersion: 1, txsLimits: { gas: { daGas: 1e6, l2Gas: 1e7 } } }
  const node = { getPredictedMinFees: async () => [minFees], getNodeInfo: async () => info }
  const pxe = { sync: async () => {}, getSyncedBlockHeader: async () => ({}) }
  return new ObsidionWallet(pxe as never, node as never, "0xrollup")
}

const CAP = 10n ** 15n

it.each([
  ["at the FPC's fee-per-gas", new GasFees(CAP, CAP), false],
  ["above it in L2", new GasFees(CAP, CAP + 1n), true],
  ["above it in DA", new GasFees(CAP + 1n, 0n), true],
])("sponsoredFeesAboveCap with a min fee %s is %s", async (_, minFees, above) => {
  expect(await walletAt(minFees).sponsoredFeesAboveCap(CAP)).toBe(above)
})
