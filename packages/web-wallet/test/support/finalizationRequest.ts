import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { encodeFinalizationRequests } from "@obsidion/sdk"
import type { Address, Hex } from "viem"

/** A burn's finalization request holding `userPayload`, as its record keeps it. */
export function finalizationRequestOf(executor: Address, userPayload: Uint8Array): Hex {
  const [request] = encodeFinalizationRequests([
    {
      executor: EthAddress.fromString(executor),
      amount: 100n,
      proverTip: 0n,
      randomness: new Fr(7n),
      withdrawalSignature: { sLo: Fr.ZERO, sHi: Fr.ZERO, rLo: Fr.ZERO, rHi: Fr.ZERO },
      userPayload: Buffer.from(userPayload),
    },
  ])
  return request!
}
