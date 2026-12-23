/**
 * Sponsored exits on the oxide-token sandbox: aztec-relay with a relayer that releases burns, and a
 * ClaimFPC with a relay balance that sponsors them.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"

import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import type { RequestedRelay } from "../../../src/relay/index.js"
import type { ClaimSponsorContext } from "../../../src/services/claimFpc/claimSponsor.js"
import type { WithdrawalOptions } from "../../../src/services/withdrawal/planWithdrawal.js"
import { AZTEC, type ClaimFPCFixture } from "../claimFpc/claimFpcFixture.js"
import {
  fundRelayBalance,
  releasedWithdrawal,
  runRelease,
  setupRelease,
} from "../claimFpc/releaseFixture.js"
import type { OxideTokenSandbox } from "../oxide/oxideTokenSandbox.js"
import type { RelayFixture } from "./relayFixture.js"
import { exitSponsor, setupExitFpc } from "./sponsoredExit.js"

/** The relay balance the sandbox's ClaimFPC starts with: several releases' worth. */
export const SANDBOX_RELAY_BALANCE = 5_000n * AZTEC

export interface SandboxExits {
  relay: RelayFixture
  fpc: ClaimFPCFixture
  /** `user`'s sponsor: it subscribes `user` in its first batch, and spends the allowance after. */
  sponsor(user: AztecAddress): Promise<ClaimSponsorContext>
  /** The sandbox's payout to a burn's recipient, released at the L1 fees read now. */
  withdrawal(): Promise<WithdrawalOptions>
  /** Steps the relayer until it ran `request` on L1. */
  release(request: Pick<RequestedRelay, "requestId">): Promise<void>
}

/** Deploys aztec-relay and a ClaimFPC that sponsors exits of `sandbox`'s token, and funds its relays. */
export async function setupSandboxExits(sandbox: OxideTokenSandbox): Promise<SandboxExits> {
  const { wallet, sponsoredFeePaymentMethod } = sandbox
  const relay = await setupRelease(sandbox)
  const fpc = await setupExitFpc(wallet, sandbox.accounts[0]!, sponsoredFeePaymentMethod, {
    relayLedger: relay.ledger.address,
    oxideWithdrawers: [relay.oxideWithdrawer],
  })
  await fundRelayBalance(sandbox, relay, fpc.fpcAddress, SANDBOX_RELAY_BALANCE)

  return {
    relay,
    fpc,
    sponsor: (user) => exitSponsor(wallet, fpc, user),
    withdrawal: () => releasedWithdrawal(sandbox, relay),
    release: (request) => runRelease(sandbox, relay, request),
  }
}

/** An Obsidion account in `sandbox`'s wallet. */
export function sandboxUser(sandbox: OxideTokenSandbox): Promise<ObsidionAccount> {
  return sandbox.wallet.createObsidionAccount(
    Fr.random(),
    new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer()),
  )
}

/** A {@link sandboxUser} that holds `amount` of the sandbox's token in private, deposited on L1. */
export async function fundedSandboxUser(
  sandbox: OxideTokenSandbox,
  amount: bigint,
): Promise<ObsidionAccount> {
  const user = await sandboxUser(sandbox)
  await sandbox.fundPrivateBalance({ amount, recipient: user.getAddress() })
  return user
}
