/**
 * The chain read behind the sponsored-transaction allowance, in its own module so UI fixtures can
 * replace it. It reads the instance, rail and payer that `claimSponsorContext` picks for this
 * account's sponsored batches: the instance may be a retired generation the account is still
 * subscribed on, and the payer another account of this wallet's whose note the batches spend. While
 * the account's registration is pending no instance is picked yet, so the current one answers.
 */
import {
  readClaimFpcAllowance,
  type ClaimSponsorContext,
  type ContractService,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { WalletError } from "@obsidion/core/errors"
import type { AllowanceRead } from "../../core/sponsorship/allowanceStore"
import type { AccountService } from "../account/account"
import type { Service } from "../runtime/service"
import { signerKitOf } from "../session/session"
import type { ClaimSponsorDeps } from "./claimSponsorship"
import { RAIL_REGISTERED } from "./rails"

/** The services an account session's allowance reads over. */
interface SignerServices {
  wallet: Service<ObsidionWallet>
  contractService: Service<ContractService>
  account: AccountService | null
}

/** What the allowance reads over: the session's wallet, contracts and account once up. */
export const sponsorDeps = async <S extends ClaimSponsorDeps["session"] & SignerServices>(
  session: S,
  signal?: AbortSignal,
): Promise<ClaimSponsorDeps & { session: S }> => ({
  session,
  ...(await signerKitOf(session, signal)),
})

/** The allowance on the account's sponsored rail; `read` is the chain read, which tests replace. */
export async function readSponsoredAllowance(
  deps: ClaimSponsorDeps,
  read = readClaimFpcAllowance,
): Promise<AllowanceRead> {
  let sponsor: ClaimSponsorContext
  try {
    sponsor = await deps.session.page.sponsors.context(deps, RAIL_REGISTERED)
  } catch (error) {
    if (!(error instanceof WalletError && error.code === "registration.pending")) throw error
    sponsor = (await deps.session.page.sponsors.rail(deps, RAIL_REGISTERED)).sponsor
  }
  const payer = sponsor.payer ?? deps.account.getAddress()
  const allowance = await read(
    deps.wallet,
    sponsor.fpcAddress,
    sponsor.fpcArtifact,
    payer,
    sponsor.railId,
  )
  return {
    fpcAddress: sponsor.fpcAddress.toString(),
    railId: sponsor.railId,
    payer: payer.toString(),
    allowance,
  }
}
