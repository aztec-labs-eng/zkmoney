/**
 * Sponsored-userOp glue for the account-service relay. Onboarding no longer sponsors userOps
 * (registration is deposit-gated), but the post-migration L2-address self-heal (DESIGN.md §3.4.3)
 * still lands `Registry.updateUserL2Address` as one sponsored op: build → sponsor → adopt →
 * sign → bundle → poll the receipt. These are the wire transforms and the receipt poll that path
 * shares with the account-service client.
 */

import type { Hex } from "viem"
import type { PackedUserOperation } from "@oxide/l1-contracts"
import type {
  AccountServiceClient,
  SponsorResponse,
  UserOpJson,
  UserOpReceipt,
} from "./accountServiceClient"

/** The gated sponsor/bundle routes plus the open receipt read the self-heal relay drives. */
export type OxideSponsoredOpRoutes = Pick<AccountServiceClient, "sponsor" | "bundle" | "receipt">

// Bundling is async: /bundler/bundle returns a userOpHash and the client polls /bundler/receipt
// until the op lands. The timeout covers L1 congestion; repeat polls fall under the service's
// receipt-cache TTL.
const RECEIPT_POLL_MS = 1000
const RECEIPT_TIMEOUT_MS = 180_000

/** PackedUserOperation → the account-service JSON wire shape (bigints → decimal strings). */
export function packedToJson(op: PackedUserOperation): UserOpJson {
  return {
    sender: op.sender,
    nonce: op.nonce.toString(),
    initCode: op.initCode,
    callData: op.callData,
    accountGasLimits: op.accountGasLimits,
    preVerificationGas: op.preVerificationGas.toString(),
    gasFees: op.gasFees,
    paymasterAndData: op.paymasterAndData,
    signature: op.signature,
  }
}

/**
 * Adopt the sponsored fields into the locally-built op. ONLY the four fields the sponsorship fixes
 * are taken from the server — sender, nonce, initCode, and callData stay ours, so a malicious
 * sponsor can re-price gas (its own spend) but never redirect what the op does.
 */
export function adoptSponsorship(
  op: PackedUserOperation,
  sponsored: SponsorResponse,
): PackedUserOperation {
  return {
    ...op,
    accountGasLimits: sponsored.accountGasLimits,
    preVerificationGas: BigInt(sponsored.preVerificationGas),
    gasFees: sponsored.gasFees,
    paymasterAndData: sponsored.paymasterAndData,
  }
}

/** Polls the bundler until the op lands. Throws on timeout. */
export async function waitForUserOpReceipt(
  accountService: Pick<AccountServiceClient, "receipt">,
  userOpHash: Hex,
  sleep: (ms: number) => Promise<void>,
  timeoutMs: number = RECEIPT_TIMEOUT_MS,
): Promise<UserOpReceipt> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const { receipt } = await accountService.receipt({ userOpHash })
    if (receipt) return receipt
    if (Date.now() >= deadline) {
      throw new Error(`userOp ${userOpHash} not included within ${Math.round(timeoutMs / 1000)}s`)
    }
    await sleep(RECEIPT_POLL_MS)
  }
}
