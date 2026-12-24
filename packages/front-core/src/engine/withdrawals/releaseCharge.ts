/** What a burn's release request holds of the allowance that pays its batch, checked before the burn is signed. */
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  plainPayoutRelease,
  withdrawalGasLimit,
  type MeasuredRelease,
} from "@obsidion/l1-contracts/relay_gas.js"
import {
  buildExecutorPayout,
  buildWithdrawalRelease,
  readClaimFpcAllowance,
  type ClaimSponsorContext,
  type ObsidionWallet,
  type WithdrawalDeployment,
  type WithdrawalOptions,
} from "@obsidion/sdk"
import { getAddress } from "viem"
import {
  allowanceCovers,
  assertAllowancePays,
  deriveAllowanceState,
  type SponsoredAllowanceState,
} from "../../core/sponsorship/allowanceState"
import { WalletError } from "../errors"

/** What a burn moves, as its release request sizes it. */
export interface ChargedBurn {
  from: AztecAddress
  recipient: EthAddress
  amount: bigint
}

/** What a burn's release was measured as: its route's, or a plain payout's of the deployment's token. */
export function measuredRelease(
  tuple: Pick<WithdrawalDeployment, "token">,
  options: Pick<WithdrawalOptions, "multiStep" | "release">,
): MeasuredRelease | undefined {
  return options.multiStep
    ? options.multiStep.measured
    : plainPayoutRelease({
        chainId: options.release.domain.l1ChainId,
        token: getAddress(tuple.token),
      })
}

/**
 * What the release request of a burn settled as `options` charges its batch on `sponsor`'s rail. A
 * request the rail refuses at the offer's L1 fees throws `sponsorship.feesTooHigh`.
 */
export function releaseCharge(
  wallet: ObsidionWallet,
  sponsor: ClaimSponsorContext,
  tuple: WithdrawalDeployment,
  burn: ChargedBurn,
  options: WithdrawalOptions,
): bigint {
  const { quote, domain, latency } = options.release
  if (!tuple.oxideWithdrawer || !tuple.feeJar)
    throw new WalletError("config.invalid", "The withdrawal deployment has no release contract")
  if (latency && latency.tip > sponsor.maxLatencyTip)
    throw new WalletError("sponsorship.feesTooHigh", "latency tip above the rail's cap")
  const operation = options.multiStep
    ? options.multiStep.operation
    : buildExecutorPayout(options.executorPayout, { ...burn, proverTip: 0n })
  return buildWithdrawalRelease(
    wallet,
    sponsor,
    {
      oxideWithdrawer: getAddress(tuple.oxideWithdrawer),
      domain,
      feeJar: getAddress(tuple.feeJar),
    },
    operation,
    quote,
    { gasLimit: withdrawalGasLimit(measuredRelease(tuple, options)), latency },
  ).charge
}

/** What is left of the allowance that pays a batch on `sponsor`'s rail; `read` is the chain read, which tests replace. */
export async function releaseAllowance(
  deps: { wallet: ObsidionWallet; account: { getAddress(): AztecAddress } },
  sponsor: ClaimSponsorContext,
  read = readClaimFpcAllowance,
): Promise<SponsoredAllowanceState> {
  const allowance = await read(
    deps.wallet,
    sponsor.fpcAddress,
    sponsor.fpcArtifact,
    sponsor.payer ?? deps.account.getAddress(),
    sponsor.railId,
  )
  return deriveAllowanceState(allowance)
}

/**
 * Refuses a burn whose release request `sponsor`'s payer cannot pay, as `assertAllowancePays` does,
 * before anything is signed. The batch's L2 fee is not counted: the wallet refuses a batch that
 * cannot pay it once it has simulated it.
 */
export async function assertReleaseCovered(
  deps: { wallet: ObsidionWallet; account: { getAddress(): AztecAddress } },
  sponsor: ClaimSponsorContext,
  charge: bigint,
  read = readClaimFpcAllowance,
): Promise<void> {
  if (allowanceCovers(await releaseAllowance(deps, sponsor, read), charge)) return
  // That read ran at the PXE's last sync, and the allowance may have refilled since.
  await deps.wallet.advance()
  assertAllowancePays(await releaseAllowance(deps, sponsor, read), charge)
}
