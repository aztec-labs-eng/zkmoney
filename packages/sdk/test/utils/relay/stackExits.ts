/**
 * Sponsored exits on a running stack: a ClaimFPC of the suite's own on the stack's RelayLedger, with
 * a relay balance. The stack's relayer runs the releases.
 */
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import {
  RelayLedgerContract,
  ensureContractRegisteredInPXE,
  getRelayLedgerArtifact,
} from "@obsidion/contracts"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import type { Address } from "viem"

import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import type { ClaimSponsorContext } from "../../../src/services/claimFpc/claimSponsor.js"
import type { ReleaseOffer } from "../../../src/services/withdrawal/planWithdrawal.js"
import { depositRelayBalance, fundedL1Client } from "./relayFixture.js"
import { EXIT_RAIL_ALLOWANCE, exitSponsor, readExitOffer, setupExitFpc } from "./sponsoredExit.js"

/** A bridge of the stack, as its manifest serves it. */
type StackBridge = Pick<OxideEnvTuple, "portal" | "relayLedger" | "relayVault" | "oxideWithdrawer">

export interface StackExits {
  /** `user`'s sponsor: it subscribes `user` in its first batch, and spends the allowance after. */
  sponsor(user: AztecAddress): Promise<ClaimSponsorContext>
  /** What a burn of `bridge`'s token offers its release now. */
  offer(bridge: Pick<OxideEnvTuple, "portal">): Promise<ReleaseOffer>
}

/** A field every bridge of a stack with aztec-relay serves. */
function served<T>(value: T | undefined, field: string): T {
  if (value === undefined) throw new Error(`the stack's manifest serves no ${field}`)
  return value
}

/**
 * Deploys a ClaimFPC that sponsors exits of `bridges`' tokens through the stack's aztec-relay, and
 * deposits one account's daily allowance as its relay balance: the rail lets an account request no
 * more.
 */
export async function setupStackExits(
  stack: {
    wallet: ObsidionWalletTest
    accounts: BaseAccount[]
    sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  },
  bridges: readonly [StackBridge, ...StackBridge[]],
): Promise<StackExits> {
  const { wallet, sponsoredFeePaymentMethod } = stack
  const admin = stack.accounts[0]!
  const ledger = served(bridges[0].relayLedger, "relayLedger")
  const vault = served(bridges[0].relayVault, "relayVault")
  if (bridges.some((b) => b.relayLedger !== ledger || b.relayVault !== vault)) {
    throw new Error("the bridges relay through more than one ledger and vault")
  }
  const relayLedger = AztecAddress.fromStringUnsafe(ledger)
  const fpc = await setupExitFpc(wallet, admin, sponsoredFeePaymentMethod, {
    relayLedger,
    oxideWithdrawers: [
      ...new Set(bridges.map((b) => served(b.oxideWithdrawer, "oxideWithdrawer").toLowerCase())),
    ] as Address[],
  })

  const l1 = await fundedL1Client()
  const aztec = (await wallet.node.getL1ContractAddresses()).feeJuiceAddress.toString() as Address
  const credit = await depositRelayBalance(
    { l1, aztec, vault: vault as Address },
    wallet,
    fpc.fpcAddress,
    EXIT_RAIL_ALLOWANCE,
  )
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, relayLedger, getRelayLedgerArtifact)
  await RelayLedgerContract.at(relayLedger, await getRelayLedgerArtifact(), wallet)
    .methods.credit(credit.app, credit.amount, credit.messageLeafIndex)
    .send({ from: admin.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })

  return {
    sponsor: (user) => exitSponsor(wallet, fpc, user),
    offer: async ({ portal }) =>
      readExitOffer(
        wallet.node,
        l1,
        await new OxidePortalContract(l1, portal as Address).getPortalDomain(),
      ),
  }
}
