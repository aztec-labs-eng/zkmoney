import { Fr } from "@aztec-labs/aztec.js/fields"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  WalletError,
  deriveSwapEscrowRecoverySalt,
  type WithdrawalProvenance,
  type WithdrawalRecord,
  accountKitOf,
} from "@obsidion/front-core/headless"
import {
  acrossOutRoute,
  stableConversionMinOut,
  buildExecutorAcrossOut,
  buildExecutorBridgeOut,
  nextOperationId,
  type AcrossOutToken,
  type WithdrawalOptions,
} from "@obsidion/sdk"
import { formatUnits, type Address, type Hex } from "viem"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { usdBalance } from "../../format"
import { assertWithinWithdrawalLimit } from "../../limits/withdrawalLimit"
import { runOperation } from "../../operations/operations"
import { flowCancelled } from "../../operations/flowCancelled"
import {
  burnContext,
  currentDeployment,
  runSponsoredBurn,
  sessionSwapRecoverer,
  type SwapRecoverer,
  type WithdrawDeps,
  type WithdrawStage,
} from "./withdrawGateway"
import type { SipaAddresses } from "../deposit/sipaAddresses"
import {
  acrossFeeInDai,
  requireBridgeOutRail,
  type BridgeOutChainProfile,
  type BridgeOutPriced,
  type BridgeOutReads,
} from "./bridgeOutQuote"

/** What a bridge-out pays and lands, chosen and priced before the burn. */
export interface BridgeOutChoice {
  chain: BridgeOutChainProfile
  token: AcrossOutToken
  quote: BridgeOutPriced
}

type BridgeLegArgs = BridgeOutChoice & {
  from: AztecAddress
  amount: bigint
  recipient: Address
  proverTip?: bigint
  recoverer: SwapRecoverer
  /** Where Across refunds WETH it does not fill: a deposit address of the wallet's own. */
  refundAddress?: Address
}

interface BridgeLeg {
  record: Partial<WithdrawalRecord>
  /** The sdk options of the burn: the executor route it runs. */
  options: Pick<WithdrawalOptions, "multiStep">
}

/**
 * The bridge leg of a burn from `tuple`: the executor route the burn runs, what its record keeps,
 * and its sdk options. `recoverer` takes back what Across refunds.
 */
export async function planBridgeLeg(
  { chain }: { chain: BridgeOutReads },
  tuple: OxideEnvTuple,
  args: BridgeLegArgs,
): Promise<BridgeLeg> {
  const rail = await requireBridgeOutRail(chain, tuple)
  const leg = executorBridgeLeg(rail.deployment, args)
  // The tracker reads a recovery off the executor the record names.
  const deployment = await currentDeployment(tuple, "plain")
  const executor = rail.deployment.executor.address as Hex
  return {
    ...leg,
    record: { ...leg.record, ...(deployment && { deployment: { ...deployment, executor } }) },
  }
}

/**
 * A bridge leg on the deployment's `MultiStepExecutor`: the release pays the fee jar, converts the
 * DAI and deposits it to Across. USDC and USDT refund to `recoverer`'s account; WETH, for ETH,
 * refunds to `refundAddress`, whose sweep brings it into the wallet's ether. The conversion's
 * floors and Across's fee are the quote's, so the route lands the recorded `minReceived`.
 */
function executorBridgeLeg(
  deployment: Parameters<typeof buildExecutorBridgeOut>[0],
  args: BridgeLegArgs,
): BridgeLeg {
  const route = acrossOutRoute(args.token, args.chain.chainId)
  if (!route) throw new WalletError("invariant", "Across has no route there")
  const { quote } = args
  const proverTip = args.proverTip ?? 0n
  const relayerTip = quote.tip.relayerTip
  const nonce = Fr.random().toString() as Hex
  const burn = {
    chainId: args.chain.chainId,
    recipient: args.recipient,
    acrossFee: quote.acrossFee,
    from: args.from,
    amount: args.amount,
    proverTip,
    relayerTip,
    fee: quote.withdrawalFee,
    recovery: {
      account: args.recoverer.account,
      salt: deriveSwapEscrowRecoverySalt(args.recoverer.secret, nonce),
    },
    nonce,
  }
  let refundTo: Address = args.recoverer.account
  let built
  if (args.token === "ETH") {
    if (!quote.toEth || !args.refundAddress) {
      throw new WalletError(
        "invariant",
        "a route to ETH needs its swap floors and a refund address",
      )
    }
    refundTo = args.refundAddress
    built = buildExecutorAcrossOut(deployment, {
      ...burn,
      source: "DAI",
      token: "ETH",
      conversionMinOut: quote.toEth.conversionMinOut,
      usdcMinOut: quote.toEth.usdcMinOut,
      refundTo,
    })
  } else {
    built = buildExecutorBridgeOut(deployment, {
      ...burn,
      token: args.token,
      conversionMinOut: stableConversionMinOut({
        amount: args.amount,
        proverTip,
        fee: quote.withdrawalFee,
        relayerTip,
      }),
    })
  }
  return {
    options: { multiStep: { operation: built.operation, executor: deployment.executor } },
    record: {
      withdrawalFee: quote.withdrawalFee.toString(),
      relayerTip: "0",
      swapOutput: args.token,
      swapOutputDecimals: route.outputDecimals,
      bridgeOut: {
        provider: "across",
        chainId: args.chain.chainId,
        chainName: args.chain.name,
        minReceived: quote.minReceived.toString(),
        acrossFee: quote.acrossFee.toString(),
        nonce,
        relayerTip: relayerTip.toString(),
        executor: deployment.executor.address as Address,
        refundTo,
        ...(quote.toEth && { acrossFeeSource: acrossFeeInDai(quote).toString() }),
      },
    },
  }
}

/**
 * A withdrawal that lands on another chain: the burn pays the deployment's `MultiStepExecutor`,
 * whose release converts the DAI and deposits it to Across for `recipient`. The recovery salt comes
 * from this wallet's secret, so a restored wallet can recover the burn.
 */
export function submitBridgeOut(
  deps: WithdrawDeps & {
    session: {
      page: { chain: BridgeOutReads }
      /** Hands out a deposit address of the wallet's own, which an Across refund of WETH lands on. */
      sipaAddresses?: Pick<SipaAddresses, "depositAddress"> | null
    }
  },
  args: BridgeOutChoice & {
    recipient: Address
    recipientAlias?: string
    /** Where the recipient came from; an address the user entered when unset. */
    recipientProvenance?: WithdrawalProvenance
    /** The burn, in DAI base units. */
    amountAtomic: bigint
    proverTip?: bigint
  },
  onStage: (stage: WithdrawStage) => void,
): Promise<WithdrawalRecord> {
  const amount = args.amountAtomic
  const summary = `${usdBalance(formatUnits(amount, DEFAULT_DECIMALS))} to ${args.chain.name}`
  return runOperation(
    deps.session,
    flowCancelled(deps.session.page.platform),
    { operationId: nextOperationId("withdraw"), flow: "withdraw", summary },
    async (op) => {
      onStage("building")
      const kit = { ...deps, ...(await accountKitOf(deps.session)) }
      const { page } = deps.session
      assertWithinWithdrawalLimit(amount, await page.chain.currentTxAmountCap.read())
      const ctx = await burnContext(kit, args.recipient, args.chain.chainId)
      const refundAddress = args.token === "ETH" ? await ethRefundAddress(deps.session) : undefined
      const leg = await planBridgeLeg(page, ctx.tuple, {
        ...args,
        from: kit.account.getAddress(),
        amount,
        recoverer: await sessionSwapRecoverer(deps.session, ctx.tuple),
        ...(refundAddress && { refundAddress }),
      })
      const { record } = await runSponsoredBurn(
        op,
        kit,
        ctx,
        {
          recipient: args.recipient,
          recipientAlias: args.recipientAlias,
          recipientProvenance: args.recipientProvenance,
          amount,
          record: leg.record,
          options: leg.options,
          proverTip: args.proverTip,
        },
        onStage,
      )
      return record
    },
  )
}

/**
 * Where Across refunds WETH it does not fill: a single-use deposit address of the wallet's own,
 * whose sweep lands it in the wallet's ether. Its broadcast lands behind the burn, hours before
 * any refund can.
 */
export async function ethRefundAddress(session: {
  sipaAddresses?: Pick<SipaAddresses, "depositAddress"> | null
}): Promise<Address> {
  if (!session.sipaAddresses) throw new WalletError("deposit.addressUnpublished")
  const { address } = await session.sipaAddresses.depositAddress(ETH_REFUND_TAG)
  return address
}

/** What a refund address is named among the wallet's deposit addresses. */
const ETH_REFUND_TAG = "refund"
