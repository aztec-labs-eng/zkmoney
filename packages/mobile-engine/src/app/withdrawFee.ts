// A withdrawal's fee, paid by the SponsorFPC as a payment's is: a testnet stopgap until the fee rail
// covers withdrawals. Its own file, so payments.ts stays as the ClaimFPC rail's PR (#4054) edits it.
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { FEE_MULTIPLIER, Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { getBlockBaseMaxFees, ObsidionFeeJuicePaymentMethod } from "@obsidion/sdk"

/** The SponsorFPC pays for any account, but mainnet's holds no funds to pay with. */
export const sponsored = (network: Network) => network !== Network.MAINNET

export function refuseMainnet(network: Network) {
  if (!sponsored(network))
    throw new WalletError("sponsorship.paused", "nothing pays this page's fees on mainnet")
}

/** The SponsorFPC's payment of a transaction's fee, at the node's fees now. */
export async function sponsoredFee(node: AztecNode, sponsor: Promise<AztecAddress>) {
  const [address, fees, info] = await Promise.all([
    sponsor,
    getBlockBaseMaxFees(node),
    node.getNodeInfo(),
  ])
  const settings = GasSettings.fallback({
    maxFeesPerGas: fees.mul(FEE_MULTIPLIER),
    gasLimits: Gas.from(info.txsLimits.gas),
  })
  return new ObsidionFeeJuicePaymentMethod(address, settings)
}
