/**
 * The account's authorization of a verified SIPA: the `DepositAuth.authorize` call the wallet
 * dispatches, and the witness L1 holds for it once the call is mined.
 */

import type { SendInteractionOptions } from "@aztec-labs/aztec.js/contracts"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import {
  buildAuthorizeCall,
  type AuthorizeArgs,
  type DepositAuthHandle,
} from "@oxide/oxide-client/verified_deposit.js"
import type { DepositAuthorization } from "@oxide/oxide-lib/authorization.js"

export type { AuthorizeArgs, DepositAuthHandle }
export type {
  DepositAuthorization,
  DepositAuthorizationDomain,
} from "@oxide/oxide-lib/authorization.js"
export type { AuthorizationWitness } from "@oxide/oxide-client/authorization_witness.js"
export {
  readVerifiedWitness,
  type SentAuthorization,
  type VerifiedWitness,
} from "@obsidion/app-client/verified_sipa.js"

/** An `authorize` call that is not sent, and the authorization it emits. */
export interface VerifiedAuthorization {
  /** The `innerCalls` of a sponsored batch. */
  innerCalls: FunctionCall[]
  authorization: DepositAuthorization
}

/**
 * The `authorize` call of `args`, for the wallet to send in a transaction of its own. Sent
 * `from: NO_FROM`, the transaction needs `args.user` in `additionalScopes`, so the PXE reads the
 * account's credential note. `from` reads the tier's limit.
 */
export async function buildVerifiedAuthorization(
  depositAuth: DepositAuthHandle,
  args: AuthorizeArgs,
  from: Pick<SendInteractionOptions, "from">,
): Promise<VerifiedAuthorization> {
  const { call, authorization } = await buildAuthorizeCall(depositAuth, args, from)
  return { innerCalls: (await call.request()).calls, authorization }
}
