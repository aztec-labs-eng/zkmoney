/**
 * Getting the bytes a proof needs, without keeping them.
 *
 * This service does not cache email. The message a proof is built from is re-fetched from Gmail at
 * prove time, held for the life of one job, and dropped when it ends — there is no table for it and
 * there must never be one. Everything downstream takes it as an argument for exactly that reason.
 *
 * Repair is the reference's, called and not restated: `mail-core` owns the search for the
 * reconstruction whose canonical form hashes to the signed `bh=`, and the prover runs the same
 * search again on the bytes that arrive. What this adds is the repair's name, for telemetry.
 */

import type { RawMessage } from "../gmail/types.js"
import type { MailCoreOps } from "../scan/mailCoreOps.js"

/** The one Gmail call a proof needs. Narrower than the client, so a fake is one function. */
export interface RawMessageSource {
  getRawMessage(id: string): Promise<RawMessage>
}

export interface ProvableMessage {
  /** The delivered bytes. In memory for the job's life; never persisted, logged or hashed into a row. */
  bytes: Uint8Array
  /** Which gateway repair made the body hash verify. Null when none was needed, or none worked. */
  repair: string | null
}

export async function messageForProving(
  source: RawMessageSource,
  mail: Pick<MailCoreOps, "repairGatewayBodyHash">,
  gmailMessageId: string,
): Promise<ProvableMessage> {
  const fetched = await source.getRawMessage(gmailMessageId)
  const repaired = await mail.repairGatewayBodyHash(fetched.raw)
  return { bytes: repaired.raw, repair: repaired.outcome.applied }
}
