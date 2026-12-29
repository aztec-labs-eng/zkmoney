/**
 * A voucher lets a payer with no account tell the requester they paid another way. The requester's
 * allowance gives it to a key that comes from the request's id, so the link alone reaches it. It pays
 * for one transaction.
 */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import type { Chain, ClaimSponsorDeps, Page } from "@obsidion/front-core/headless"
import {
  giftVoucherInteraction,
  RAIL_REGISTERED,
  RAIL_VOUCHER,
  requestPayerSecret,
  sponsoredAccounts,
  UnknownRailError,
  type ClaimSponsorContext,
} from "@obsidion/sdk"

/** The address request `requestId`'s voucher is for, with its keys in this PXE. It is never deployed. */
export async function requestPayer(
  wallet: Chain["wallet"],
  requestId: string,
): Promise<AztecAddress> {
  const keys = await deriveKeys(requestPayerSecret(requestId))
  return (await wallet.pxe.registerAccount(keys, Fr.ZERO)).address
}

/** The sponsor a voucher pays through; undefined on a deployment with no vouchers. */
export async function voucherSponsor(
  page: Pick<Page, "sponsors">,
  chain: Chain,
): Promise<ClaimSponsorContext | undefined> {
  try {
    return (await page.sponsors.rail(chain, RAIL_VOUCHER)).sponsor
  } catch (error) {
    if (error instanceof UnknownRailError) return undefined
    throw error
  }
}

/** One call per request, which gives its payer a voucher, and the keys those calls need in scope. */
export async function giftVouchers(
  deps: ClaimSponsorDeps,
  voucher: ClaimSponsorContext,
  requestIds: readonly string[],
): Promise<{ calls: ContractFunctionInteraction[]; scopes: AztecAddress[] }> {
  const { wallet, account, session } = deps
  const sponsor = await session.page.sponsors.context(deps, RAIL_REGISTERED)
  const { user } = sponsoredAccounts(sponsor, account.getAddress()).args
  const scopes: AztecAddress[] = []
  for (const requestId of requestIds) scopes.push(await requestPayer(wallet, requestId))
  return {
    calls: scopes.map((payer) =>
      giftVoucherInteraction(wallet, sponsor, user, payer, voucher.railId),
    ),
    scopes,
  }
}
