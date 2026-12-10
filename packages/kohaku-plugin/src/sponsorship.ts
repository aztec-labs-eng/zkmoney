/**
 * Who pays an account's L2 txs: the broadcast that announces a deposit address, and the unshield's
 * burn. A zk.money account rides zk.money's ClaimFPC, which admits it on the registered rail once its
 * name's registration minted the rail's subscription. Any other account brings an Aztec fee payment
 * method, such as the SponsoredFPC a testnet runs or a paymaster of the wallet's own.
 */
import { SponsoredFeePaymentMethod, type FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { claimSponsorRail, type ClaimSponsorRailDeps } from "@obsidion/front-core/headless"
import {
  RAIL_REGISTERED,
  ensureContractRegisteredInPXE,
  getSponsoredFPCInstance,
  type ClaimSponsorContext,
  type ObsidionWallet,
} from "@obsidion/sdk"

export type ZkMoneySponsorship = ClaimFpcSponsorship | FeePaymentSponsorship

export interface ClaimFpcSponsorship {
  kind: "claimFpc"
  /** The context a batch rides on the registered rail. */
  context(deps: ClaimSponsorRailDeps): Promise<ClaimSponsorContext>
}

export interface FeePaymentSponsorship {
  kind: "feePayment"
  /** Pays a tx the account sends from its own entrypoint. */
  paymentMethod(wallet: ObsidionWallet): Promise<FeePaymentMethod>
}

/** zk.money's ClaimFPC, for an account with a registered name. */
export function claimFpcSponsorship(): ClaimFpcSponsorship {
  return {
    kind: "claimFpc",
    context: async (deps) => (await claimSponsorRail(deps, RAIL_REGISTERED)).sponsor,
  }
}

/** The SponsoredFPC that Aztec deploys on its testnets, which pays every tx. */
export function sponsoredFpcSponsorship(): FeePaymentSponsorship {
  return {
    kind: "feePayment",
    async paymentMethod(wallet) {
      const { address } = await getSponsoredFPCInstance()
      await ensureContractRegisteredInPXE(
        wallet.pxe,
        wallet.node,
        address,
        async () =>
          (
            await import("@aztec-labs/noir-contracts.js/SponsoredFPC")
          ).SponsoredFPCContract.artifact,
      )
      return new SponsoredFeePaymentMethod(address)
    },
  }
}
