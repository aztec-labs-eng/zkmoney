/**
 * Staking for the browser: a stake burns DAI into a stake escrow over the rails a withdrawal uses, and oxide's relayer
 * releases it and runs the escrow, which swaps to AZTEC and deposits into the staking vault for the wallet's staking
 * account. The withdrawal tracker follows the escrow leg; nothing here calls a contract itself.
 */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  nextOperationId,
  predictAccountAddress,
  registerBroadcaster,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import {
  buildStakeMove,
  deriveStakingBootstrapKey,
  hasStakingStack,
  quoteStakeMove,
  readStakingPosition,
  tupleField,
  type StakeQuote,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { formatUnits, type Address, type Hex } from "viem"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { fpcFundingCut } from "../fees/fpcFundingCut"
import { assertWithinWithdrawalLimit } from "../limits/withdrawalLimit"
import { claimSponsorContext } from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { runOperation, type OperationHandle } from "../operations/operations"
import {
  getWithdrawalStore,
  noteSponsoredMine,
  ownSwapRecoverer,
  runBurn,
  withdrawalOptions,
} from "../withdraw/withdrawGateway"
import { usdAtomicFloor } from "../../ui/format"
import { StakeQuoteChangedError, type StakeStage, type StakingSource } from "./stakingState"

export interface StakingDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  /** The DAI token service a stake burns from. */
  tokenService: TokenService
}

/** The deployment carries every staking contract: what shows the staking surfaces. */
export async function getStakingTuple(): Promise<OxideEnvTuple | undefined> {
  const tuple = await getOxideTuple(getConfig())
  return hasStakingStack(tuple) ? tuple : undefined
}

/** The staking records among the withdrawals: every stake this device knows. */
export const stakeRecords = (records: readonly WithdrawalRecord[]): WithdrawalRecord[] =>
  records.filter((record) => record.stakeMove)

export function createStakingSource(deps: StakingDeps, tuple: OxideEnvTuple): StakingSource {
  const config = getConfig()
  const client = l1PublicClient(config)
  let account: Promise<Address> | undefined
  const stakingAccount = () => {
    account ??= (async () => {
      const msk = await getAuthService().getSecretKey()
      if (!msk) throw new Error("Unlock your wallet with your passkey and try again.")
      return predictAccountAddress(
        client,
        tupleField(tuple, "accountFactory"),
        deriveStakingBootstrapKey(msk).address,
      )
    })()
    account.catch(() => (account = undefined))
    return account
  }

  const read = async () => {
    const store = getWithdrawalStore()
    await store.load()
    return readStakingPosition(client, {
      stakeVault: tupleField(tuple, "stakeVault"),
      account: await stakingAccount(),
      records: stakeRecords(store.list()),
    })
  }

  const reviewed = new Map<string, StakeQuote>()
  const quote = async (amount: bigint) => {
    const result = await quoteStakeMove(
      {
        client,
        tuple,
        receiver: await stakingAccount(),
        cutOf: (portal) => fpcFundingCut(client, portal),
      },
      amount,
    )
    reviewed.set(amount.toString(), result)
    return result
  }

  const stakeFlow = async (
    op: OperationHandle,
    amount: bigint,
    onStage: (stage: StakeStage) => void,
  ): Promise<WithdrawalRecord> => {
    onStage("building")
    assertWithinWithdrawalLimit(amount)
    if ((await deps.tokenService.getBalance()) < amount) throw new Error("Balance not enough")
    const confirmed = reviewed.get(amount.toString())
    const priced = await quote(amount)
    // Fewer shares than the review showed stops the stake; the sheet shows the new figures to confirm.
    if (confirmed && priced.minShares < confirmed.minShares)
      throw new StakeQuoteChangedError(priced)
    const recoverer = await ownSwapRecoverer(tuple)
    const receiver = await stakingAccount()
    const broadcaster = await registerBroadcaster(
      deps.wallet,
      deps.contractService,
      tupleField(tuple, "l2Broadcaster"),
    )
    const build = buildStakeMove(
      {
        broadcaster,
        tuple,
        masterSecret: recoverer.secret,
        from: deps.account.getAddress(),
        receiver,
        recoveryAccount: recoverer.account,
      },
      priced,
    )
    const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
    const options = await withdrawalOptions(tuple)
    const token = await deps.tokenService.fetchTokenInformation()
    const { record, result } = await runBurn({
      op,
      wallet: deps.wallet,
      record: {
        recipient: receiver,
        recipientProvenance: "saved-recipient",
        recipientAlias: "Staking",
        amount: formatUnits(amount, DEFAULT_DECIMALS),
        rawAmount: amount.toString(),
        relayerTip: priced.releaseTip.toString(),
        fpcFundingCut: priced.sourceCut.toString(),
        tokenSymbol: token.symbol,
        phase: "submitting",
        startTime: Date.now(),
        deployment: { portal: tuple.portal as Hex, l2Token: tuple.l2Token },
        stakeMove: build.stakeMove,
      },
      burn: () => {
        onStage("proving")
        return deps.tokenService.exitToL1PrivateSponsored(
          build.escrowOptions.escrow,
          amount.toString(),
          sponsor,
          {
            operationId: op.operationId,
            userAccount: deps.account,
            useRawAmount: true,
            withdrawal: { ...options, escrow: build.escrowOptions },
          },
        )
      },
    })
    if (!result) return record
    onStage("submitting")
    noteSponsoredMine(deps, sponsor, "stake")
    return record
  }

  const stake: StakingSource["stake"] = (amount, onStage) =>
    runOperation(
      {
        operationId: nextOperationId("withdraw"),
        flow: "stake",
        summary: `Stake ${usdAtomicFloor(amount)}`,
      },
      (op) => stakeFlow(op, amount, onStage),
    )

  return { stakingAccount, read, quote, stake }
}
