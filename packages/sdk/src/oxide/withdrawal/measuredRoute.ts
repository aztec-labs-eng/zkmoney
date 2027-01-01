import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { MeasuredRelease } from "@obsidion/l1-contracts/relay_gas.js"
import { isAddressEqual, type Address } from "viem"

/** `release` when the deployment burns `token`, the mainnet token the release's gas was measured with. */
export function measuredRoute(
  deployment: { token: Address },
  token: EthAddress,
  release: MeasuredRelease,
): MeasuredRelease | undefined {
  return isAddressEqual(deployment.token, token.toString() as Address) ? release : undefined
}
