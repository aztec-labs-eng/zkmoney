import { bestEffort } from "@obsidion/core/errors"
import {
  claimSponsorRail,
  readClaimFpcAllowance,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { allowanceCovers, deriveAllowanceState } from "./allowanceState"
import { RAIL_REGISTERED, RAIL_VOUCHER } from "./rails"

/**
 * Whether a paylink `account` creates now can carry a voucher: the deployment offers the voucher
 * rail, and the account's registered allowance covers both the create and the gift it pops. An
 * account not yet subscribed subscribes in the create batch and holds the whole allowance. A stored
 * zero counts as none, since the read cannot say whether the create renews it. Never throws: a
 * failed read is no voucher, and a link without one is still a link.
 */
export async function paylinkVoucherAvailable(deps: {
  wallet: ObsidionWallet
  contractService: ContractService
  account: Pick<ObsidionAccount, "getAddress">
}): Promise<boolean> {
  const { wallet, contractService, account } = deps
  const read = async () => {
    // The deployment has to offer the rail at all: an older one has no voucher slot.
    await claimSponsorRail(wallet, contractService, RAIL_VOUCHER)
    const { sponsor } = await claimSponsorRail(wallet, contractService, RAIL_REGISTERED)
    return readClaimFpcAllowance(
      wallet,
      sponsor.fpcAddress,
      sponsor.fpcArtifact,
      account.getAddress(),
      sponsor.railId,
    )
  }
  const allowance = await bestEffort("unknown", read())
  return allowance !== undefined && allowanceCovers(deriveAllowanceState(allowance), 2)
}
