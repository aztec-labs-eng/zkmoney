import {
  RAIL_REGISTERED,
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

interface SignerServices {
  wallet: Service<ObsidionWallet>
  contractService: Service<ContractService>
  account: AccountService | null
}

export const sponsorDeps = async <S extends ClaimSponsorDeps["session"] & SignerServices>(
  session: S,
  signal?: AbortSignal,
): Promise<ClaimSponsorDeps & { session: S }> => ({
  session,
  ...(await signerKitOf(session, signal)),
})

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
