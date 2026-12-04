/**
 * A verified SIPA: derived on the verified factory, swept by the broadcast of its authorization,
 * and recovered through its recovery account when it cannot be swept.
 */

import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { broadcastL1Operation } from "@obsidion/app-client/broadcaster_calls.js"
import type { SipaNotifier } from "@obsidion/app-client/sipa_event_calls.js"
import { verifiedSipaEvent, type VerifiedSipa } from "@obsidion/app-client/verified_sipa.js"
import type { BroadcastL1Operation } from "@obsidion/l1-contracts/l1_operation_calldata.js"
import { buildSipaBroadcast, type SipaOperationBroadcaster } from "../sipa/sipaIntents.js"

export {
  buildVerifiedSweepOperation,
  prepareVerifiedSipa,
  recoverVerifiedSipa,
  type VerifiedSipa,
} from "@obsidion/app-client/verified_sipa.js"

/**
 * The calls that broadcast the sweep `operation` in one L2 tx. With `notify`, on the SIPA's first
 * broadcast, they also send its account the `SIPA` event on the verified token, as a publish does.
 *
 * An executed operation does not sweep a later funding. The same operation broadcast again from a
 * later L2 block reopens it; one broadcast while it is waiting or pending changes nothing.
 */
export function buildVerifiedSweepBroadcast(args: {
  broadcaster: SipaOperationBroadcaster
  operation: BroadcastL1Operation
  notify?: { token: SipaNotifier; sipa: VerifiedSipa; recipient: AztecAddress; salt: Fr }
}): ContractFunctionInteraction[] {
  const { notify, broadcaster, operation } = args
  if (!notify) return [broadcastL1Operation(broadcaster, operation)]
  const event = verifiedSipaEvent(notify.sipa, notify.salt)
  return buildSipaBroadcast(notify.token, broadcaster, { recipient: notify.recipient, ...event }, [
    operation,
  ])
}
