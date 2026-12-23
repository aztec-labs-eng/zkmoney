/**
 * A burn's release as a relay request: `OxideWithdrawer.withdraw` with the burn's finalization data, which waits for
 * the proof of the burn's L2-to-L1 message. The burn's own tx requests it through the ClaimFPC, and a later batch
 * requests it again once that request expired.
 */
import { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { TxHash } from "@aztec-labs/stdlib/tx"
import { OXIDE_WITHDRAW_SELECTOR, encodeWithdrawArgs } from "@aztec-relay/oxide/withdraw_args.js"
import { ensureContractRegisteredInPXE, getRelayLedgerArtifact } from "@obsidion/contracts"
import { WalletError } from "@obsidion/core/errors"
import { encodeExecutorRelayerPayload } from "@obsidion/l1-contracts/executor.js"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import { buildSimulationFinalizationData } from "@oxide/oxide-client/submitted_withdrawal.js"
import { computeWithdrawMessageHash } from "@oxide/oxide-lib/hash.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import {
  toOutboxWithdrawal,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { concatHex, numberToHex, type Address, type Hex } from "viem"

import { claimFpcRelayRequest } from "../../feePaymentMethod/claimFpc/relayCall.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import {
  buildRelayParams,
  type L1Call,
  type RelayRequestOptions,
} from "../../relay/relayRequest.js"
import {
  relayRefusal,
  relayRequestOptions,
  type PlannedRelay,
  type RelayQuote,
  type RelaySponsor,
  type RequestedRelay,
} from "../../relay/sponsoredRelays.js"

/** Where a burn's release runs. */
export interface ReleaseDeployment {
  /** aztec-relay's `OxideWithdrawer`, the target of every release. */
  oxideWithdrawer: Address
  /** The domain of the burned token's portal, which the burn's message is addressed in. */
  domain: PortalDomain
  /** Takes the relayer tip a burn offers its release. */
  feeJar: Address
}

/**
 * The L1 call that releases the burn with `finalizationData`. Its relayer appends the Outbox witness and the
 * enclave's finalization signature.
 */
export function withdrawalReleaseCall(
  deployment: ReleaseDeployment,
  finalizationData: WithdrawalFinalizationData,
): L1Call {
  return {
    to: deployment.oxideWithdrawer,
    data: concatHex([
      numberToHex(OXIDE_WITHDRAW_SELECTOR, { size: 4 }),
      encodeWithdrawArgs({
        portal: deployment.domain.l1Portal.toString(),
        finalizationData,
        relayerPayload: encodeExecutorRelayerPayload({
          tipRecipient: EthAddress.fromString(deployment.feeJar),
        }),
      }),
    ]),
  }
}

/** The burn's L2-to-L1 message, which its release consumes. */
export function withdrawalReleaseMessage(
  domain: PortalDomain,
  finalizationData: WithdrawalFinalizationData,
): Hex {
  return computeWithdrawMessageHash(domain, toOutboxWithdrawal(finalizationData)).toString()
}

/** What a release request offers beyond its price. */
export interface ReleaseTerms {
  /** The measured gas limit of this release. */
  gasLimit: bigint
  /** Pays the first prover of the burn's checkpoint when its proof lands by `deadline`. */
  latency?: RelayRequestOptions["latency"]
}

/** The release of a burn as a later batch requests it. `burnTx` is the tx that sent the burn's message. */
export function withdrawalReleaseRelay(
  deployment: ReleaseDeployment,
  finalizationData: WithdrawalFinalizationData,
  burnTx: TxHash,
  terms: ReleaseTerms & Pick<PlannedRelay, "attempt">,
): PlannedRelay {
  return {
    call: withdrawalReleaseCall(deployment, finalizationData),
    precondition: {
      message: withdrawalReleaseMessage(deployment.domain, finalizationData),
      tx: burnTx,
    },
    ...terms,
  }
}

/** A burn's release request, as the burn's own tx carries it. */
export interface WithdrawalRelease {
  /** The FPC's relay call for the burn's finalization data: `WithdrawOperation.buildFinalizationRequestCall`. */
  call(finalizationData: WithdrawalFinalizationData): ContractFunctionInteraction
  /** What the request charges its batch. It is the same for any finalization data of the burn. */
  charge: bigint
  /** The request as its sender tracks it, for the finalization data the enclave signed. */
  requested(finalizationData: WithdrawalFinalizationData): RequestedRelay
}

/** A withdrawal whose own tx requests its release. */
export type ReleasedWithdrawal = WithdrawOperation & { release: WithdrawalRelease }

/** The release each of a batch's withdrawals carries, in their order. */
export function withdrawalReleases(withdrawals: WithdrawOperation[]): WithdrawalRelease[] {
  return withdrawals.map((withdrawal) => {
    const { release } = withdrawal as Partial<ReleasedWithdrawal>
    if (!release) throw new WalletError("invariant", "a sponsored withdrawal carries no release")
    return release
  })
}

/**
 * The release request that rides the tx of `burn`, on `sponsor`'s rail at `quote`. Every term is fixed here, so the
 * simulated call and the signed one differ only in the finalization data. A request the rail refuses at today's L1
 * fees throws `sponsorship.feesTooHigh`.
 */
export function buildWithdrawalRelease(
  wallet: ObsidionWallet,
  sponsor: RelaySponsor,
  deployment: ReleaseDeployment,
  burn: WithdrawOperation,
  quote: RelayQuote,
  terms: ReleaseTerms,
): WithdrawalRelease {
  const sizing = buildSimulationFinalizationData(burn)
  const planned = (finalizationData: WithdrawalFinalizationData): PlannedRelay => ({
    call: withdrawalReleaseCall(deployment, finalizationData),
    precondition: { message: withdrawalReleaseMessage(deployment.domain, finalizationData) },
    ...terms,
  })
  const options = {
    ...relayRequestOptions(sponsor, quote, planned(sizing)),
    salt: Fr.random().toString(),
  }
  const request = (finalizationData: WithdrawalFinalizationData) => {
    const { call, precondition } = planned(finalizationData)
    return claimFpcRelayRequest({
      fpcAddress: sponsor.fpcAddress,
      fpcArtifact: sponsor.fpcArtifact,
      rail: sponsor,
      params: buildRelayParams(call, { ...options, precondition }),
    })
  }
  let charge: bigint
  try {
    charge = request(sizing).maxCost
  } catch (error) {
    throw relayRefusal(error)
  }
  return {
    call(finalizationData) {
      const { abi, args } = request(finalizationData)
      return new ContractFunctionInteraction(wallet, sponsor.fpcAddress, abi, args)
    },
    charge,
    requested(finalizationData) {
      const { requestId, maxCost } = request(finalizationData)
      return { requestId, deadline: options.deadline, maxCost }
    },
  }
}

/** {@link buildWithdrawalRelease}, with the rail's RelayLedger in the PXE: the FPC's relay call calls into it. */
export async function planWithdrawalRelease(
  wallet: ObsidionWallet,
  ...release: Parameters<typeof buildWithdrawalRelease> extends [unknown, ...infer Rest]
    ? Rest
    : never
): Promise<WithdrawalRelease> {
  await ensureContractRegisteredInPXE(
    wallet.pxe,
    wallet.node,
    release[0].policy.relayLedger,
    getRelayLedgerArtifact,
  )
  return buildWithdrawalRelease(wallet, ...release)
}
