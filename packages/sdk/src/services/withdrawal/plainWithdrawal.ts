import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { broadcastL1Operation } from "@obsidion/app-client/broadcaster_calls.js"
import { readPlainWithdrawalFee } from "@obsidion/app-client/executors/plain_withdrawal_executor.js"
import {
  buildStablecoinWithdrawal,
  readStablecoinWithdrawalExecutor,
} from "@obsidion/app-client/executors/stablecoin_withdrawal_executor.js"
import {
  assertSwapEscrowDeployable,
  buildSwapOnWithdraw,
} from "@obsidion/app-client/withdraw_escrows/swap.js"
import {
  type FinalizationRequestBroadcastParams,
  finalizationRequestCallFor,
} from "@obsidion/app-client/withdrawal_finalization_request.js"
import type { BroadcastL1Operation } from "@obsidion/l1-contracts/l1_operation_calldata.js"
import { encodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import {
  StablecoinWithdrawalRoute,
  encodeStablecoinWithdrawalPayload,
} from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { MAINNET_USDC, MAINNET_USDT } from "@obsidion/l1-contracts/deposit_tokens.js"
import {
  BroadcasterContract,
  type ContractService,
  ensureContractRegisteredInPXE,
  getBroadcasterArtifact,
} from "@obsidion/contracts"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { MultiStepExecutor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getAddress, type Address, type Hex, type PublicClient } from "viem"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type {
  PlainWithdrawalContext,
  WithdrawOperation,
} from "../../oxide/withdrawal/plainWithdrawal.js"
import {
  swapOutputForRoute,
  type SwapOnWithdrawPlan,
  type SwapRecovery,
} from "../../oxide/escrow/swapOnWithdraw.js"
import { assertRouteOnExecutor } from "../../oxide/holdings/holdingDeployment.js"
import type { PlannedRelayExit } from "../../oxide/withdrawal/relayExit.js"
import { encodeWithdrawalMemo, memoDerivesEscrow, type EscrowMemo } from "./withdrawalMemo.js"

export type WithdrawalDeployment = Pick<
  OxideEnvTuple,
  | "portal"
  | "token"
  | "l2Token"
  | "plainWithdrawalExecutor"
  | "stablecoinWithdrawalExecutor"
  | "stablecoinWithdrawalSubsidy"
  | "l2Broadcaster"
  | "swapEscrowFactoryV2"
  | "relay"
>

export interface WithdrawalOptions {
  /** The source deployment. Absent: the contract service's current tuple. */
  tuple?: WithdrawalDeployment
  /** Reads the executor's fee, and a swap factory, which must confirm the escrow before the burn is planned. */
  l1: Pick<PublicClient, "readContract">
  /** Swap-on-withdraw: the burn pays this escrow, and the escrow's swap broadcast rides the burn tx. */
  swap?: Pick<SwapOnWithdrawPlan, "escrowArgs" | "recovery">
  /**
   * An escrow oxide-client built (a Sky savings move or a bridge-out): the burn pays `escrow` under
   * its `userPayload`, and the escrow's `l1Operation` rides the burn tx. `broadcaster` is the L2
   * broadcaster of the deployment whose relayer runs it; absent, the source's. `memo` is what the
   * escrow address commits to, checked against `escrow` and carried in the burn's recovery memo.
   * `executor` is the executor the burn pays; absent, the source's plain one. `withdrawalFee` is
   * what that executor takes, as the escrow was priced with: a Sky withdrawal executor takes none.
   */
  escrow?: {
    escrow: EthAddress
    userPayload: Buffer
    l1Operation: BroadcastL1Operation
    broadcaster?: string
    memo: Exclude<EscrowMemo, { swap: unknown }>
    executor?: Address
    withdrawalFee: bigint
  }
  /**
   * A vault move `buildMove` built: the burn pays `operation`'s executor, the deployment's
   * `MultiStepExecutor`, which the burn's recipient names, under a route through `executor`'s
   * adapters. Its memo names the move. Nothing rides the burn tx.
   */
  multiStep?: { operation: WithdrawOperation; executor: MultiStepExecutor }
  /**
   * A burn to its recipient through the deployment's stablecoin withdrawal executor, whose subsidy relays the
   * finalization request. Absent, a burn to its recipient pays the plain executor, as a backup funding does.
   */
  stablecoin?: StablecoinPayout
  /**
   * A later tx requests the burn's release from the deployment's relay, as `buildRelayExitRequest` builds it. The
   * burn's tx broadcasts no finalization request, and the burn offers no relayer tip: the relay vault pays the relayer,
   * and the relay's exit adapter names no tip recipient. It needs the deployment's `relay.exitAdapter`, and is refused
   * beside a swap or an escrow, whose run the relay cannot wait for.
   */
  relayed?: boolean
}

/**
 * What a stablecoin payout pays the recipient: DAI as is, or what the executor swaps at release, which is USDC or USDT
 * and optionally a gas share of ETH.
 */
export type StablecoinPayout = { route: "DAI" } | SwappedStablecoinPayout

/** A payout with a swap at release. A swap can fail, so the wallet holds the payout's recovery. */
export interface SwappedStablecoinPayout {
  route: "DAI" | "USDC" | "USDT"
  /** The least the recipient gets, in the output token's decimals; 0 on the DAI route. Less reverts the release,
   *  which then waits for `recover`. */
  minOut: bigint
  /** DAI the executor swaps to ETH for the recipient before its route. A pool off the price feed skips it, and the DAI
   *  stays in the route. */
  daiForGas?: bigint
  /** The account that may sign `recover`, and the salt its commitment hides it under. */
  recovery: SwapRecovery
  /** What the salt derives from. The burn's memo carries it, so a rebuilt record can still recover. */
  nonce: Hex
}

export const isSwappedPayout = (payout: StablecoinPayout): payout is SwappedStablecoinPayout =>
  "recovery" in payout

const OUTPUT_TOKENS = { USDC: MAINNET_USDC, USDT: MAINNET_USDT } as const

/** Where a burn settles and what rides its tx; the burn itself is a direct withdraw or a nested one. */
export interface PlannedPayout {
  /** The executor the burn pays. */
  executor: EthAddress
  /** The executor whose payload the batch checks, and its fee. */
  plainWithdrawal: PlainWithdrawalContext
  /** The user payload the burn commits to: the recipient it pays and the relayer tip. */
  userPayload: Buffer
  /**
   * Where the burn tx broadcasts the finalization request, so a relayer can release the burn. Absent on a relayed
   * burn.
   */
  finalizationRequest?: FinalizationRequestBroadcastParams
  /** What the relay request that releases a relayed burn targets. Absent on a burn that broadcasts its request. */
  relayExit?: PlannedRelayExit
  /** The burn's recovery memo: its escrow's args or its vault move, so a rescan rebuilds it. */
  memo: Buffer
  /** The L1 operations that run the burn's escrow, broadcast in the burn tx. */
  broadcasts: ContractFunctionInteraction[]
}

export interface PlannedWithdrawal
  extends Omit<PlannedPayout, "executor" | "userPayload" | "finalizationRequest" | "memo"> {
  operation: WithdrawOperation
}

/** The relayer tip a relayed burn offers: the relay vault pays the relayer. */
export const RELAYED_WITHDRAW_RELAYER_TIP = 0n

/** The relay's exit adapter when `tuple` serves relayed withdrawals. */
export function relayExitAdapterOf(tuple: Pick<OxideEnvTuple, "relay">): Address | undefined {
  return tuple.relay?.exitAdapter as Address | undefined
}

/**
 * The user payload a wallet burn to `recipient` commits to. It offers `WITHDRAW_RELAYER_TIP`, or the tip a relayed
 * burn names.
 */
export function plainUserPayload(
  recipient: EthAddress,
  relayerTip: bigint = WITHDRAW_RELAYER_TIP,
): Buffer {
  return encodePlainWithdrawalPayload({ recipient, relayerTip })
}

/**
 * A DAI payout with no gas share never fails, so nobody needs its `recover`: its recovery commits to `recipient` under
 * a zero salt, which shows nothing the payload does not.
 */
const DAI_RECOVERY_SALT = Fr.ZERO

/**
 * The user payload a burn to `recipient` through the stablecoin withdrawal executor commits to, DAI when no `payout`
 * names a swap; it offers `WITHDRAW_RELAYER_TIP`, or the tip a relayed burn names. An email link's proof binds it
 * before the burn is planned.
 */
export function stablecoinUserPayload(
  recipient: EthAddress,
  payout: StablecoinPayout = { route: "DAI" },
  relayerTip: bigint = WITHDRAW_RELAYER_TIP,
): Buffer {
  const swapped = isSwappedPayout(payout)
  const recovery = swapped
    ? deriveRecoveryCommitment(payout.recovery.salt, EthAddress.fromString(payout.recovery.account))
    : deriveRecoveryCommitment(DAI_RECOVERY_SALT, recipient)
  return encodeStablecoinWithdrawalPayload({
    route: StablecoinWithdrawalRoute[payout.route],
    recipient,
    daiForGas: swapped ? payout.daiForGas ?? 0n : 0n,
    minOut: swapped ? payout.minOut : 0n,
    recoveryCommitment: recovery.toString() as Hex,
    relayerTip,
  })
}

/** What a burn moves: `proverTip` defaults to zero, and a relayed burn offers none. */
export interface PlannedBurn {
  from: AztecAddress
  recipient: EthAddress
  amount: bigint
  proverTip?: bigint
}

/**
 * Plan a burn of `amount` from `from` to `recipient`, and the finalization request the same tx broadcasts. A
 * stablecoin payout settles into the deployment's stablecoin withdrawal executor, whose subsidy the request targets.
 * Any other burn settles into the plain withdrawal executor: a swap or escrow withdrawal pays the escrow `recipient`
 * names and broadcasts the escrow's run too. A vault move pays the `MultiStepExecutor` `recipient` names, and is
 * refused beside an escrow or a swap.
 *
 * A relayed burn (`options.relayed`) broadcasts nothing and offers no tip. It returns `relayExit` in place of
 * `finalizationRequest`: with the burn's tx hash, that is what `buildRelayExitRequest` releases it from.
 */
export async function planPayout(
  wallet: ObsidionWallet,
  service: ContractService,
  token: AztecAddress,
  burn: PlannedBurn,
  options: WithdrawalOptions,
): Promise<PlannedPayout> {
  const tuple = options.tuple ?? (await currentDeployment(service))
  if (tuple.l2Token.toLowerCase() !== token.toString().toLowerCase()) {
    throw new Error("The withdrawal token differs from its source deployment")
  }
  const relayAdapter = options.relayed ? relayedExitAdapter(tuple, burn, options) : undefined
  if (options.stablecoin) {
    return planStablecoinPayout(
      wallet,
      service,
      tuple,
      burn,
      options,
      options.stablecoin,
      relayAdapter,
    )
  }
  if (relayAdapter) return planRelayedPayout(tuple, burn, options, relayAdapter)
  if (!tuple.plainWithdrawalExecutor || !tuple.l2Broadcaster) {
    throw new Error("The withdrawal deployment has no plain withdrawal executor or broadcaster")
  }
  if (options.multiStep) assertVaultMove(burn, options, options.multiStep)
  const executor = EthAddress.fromString(options.escrow?.executor ?? tuple.plainWithdrawalExecutor)
  const dai = EthAddress.fromString(tuple.token)
  const [broadcaster, fee] = await Promise.all([
    registerBroadcaster(wallet, service, tuple.l2Broadcaster),
    options.escrow?.withdrawalFee ?? readPlainWithdrawalFee(options.l1, executor),
  ])

  const portal = EthAddress.fromString(tuple.portal)
  const finalizationRequest = { broadcaster, portal, payoutToken: dai }
  const plainWithdrawal = { executor, fee }

  if (options.multiStep) {
    const { operation } = options.multiStep
    return {
      executor: operation.executor,
      plainWithdrawal,
      userPayload: operation.userPayload,
      finalizationRequest,
      memo: operation.recoveryMemo ?? Buffer.alloc(0),
      broadcasts: [],
    }
  }

  if (options.escrow) {
    const { escrow, userPayload, l1Operation: run, broadcaster: runner, memo } = options.escrow
    if (!escrow.equals(burn.recipient)) {
      throw new Error("The escrow differs from the withdrawal destination")
    }
    if (!memoDerivesEscrow(memo, escrow.toString() as Address)) {
      throw new Error("The escrow args do not derive the withdrawal destination")
    }
    const runBroadcaster =
      !runner || runner.toLowerCase() === tuple.l2Broadcaster.toLowerCase()
        ? broadcaster
        : await registerBroadcaster(wallet, service, runner)
    return {
      executor,
      plainWithdrawal,
      userPayload,
      finalizationRequest,
      memo: encodeWithdrawalMemo(memo),
      broadcasts: [broadcastL1Operation(runBroadcaster, run)],
    }
  }

  if (!options.swap) {
    return {
      executor,
      plainWithdrawal,
      userPayload: plainUserPayload(burn.recipient),
      finalizationRequest,
      memo: Buffer.alloc(0),
      broadcasts: [],
    }
  }

  const { escrowArgs: swap, recovery } = options.swap
  if (!tuple.swapEscrowFactoryV2) throw new Error("The source deployment has no swap factory")
  const output = swapOutputForRoute(swap.route)
  if (!output) throw new Error(`Unknown swap route ${swap.route}`)
  const built = buildSwapOnWithdraw({
    broadcaster,
    swapEscrowFactoryV2: EthAddress.fromString(tuple.swapEscrowFactoryV2),
    dai,
    from: burn.from,
    plainWithdrawalExecutor: { address: executor, fee },
    amount: burn.amount,
    withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    proverTip: burn.proverTip ?? 0n,
    portal,
    route: swap.route,
    l1Recipient: EthAddress.fromString(swap.recipient),
    daiForGas: swap.daiForGas,
    minEthForGas: swap.minEthForGas,
    recoveryAccount: EthAddress.fromString(recovery.account),
    relayerTip: swap.relayerTip,
    nonce: swap.nonce,
    recoverySalt: recovery.salt,
  })
  if (!built.escrow.equals(burn.recipient)) {
    throw new Error("The swap escrow differs from the withdrawal destination")
  }
  if (built.operation.kind !== "withdraw") throw new Error("The swap built no withdrawal")
  // A factory with another `Args` layout could never deploy the escrow, and the burned DAI would be lost.
  await assertSwapEscrowDeployable(options.l1, built)
  return {
    executor,
    plainWithdrawal,
    userPayload: built.operation.userPayload,
    finalizationRequest,
    memo: encodeWithdrawalMemo({
      swap: {
        output,
        recipient: swap.recipient,
        factory: tuple.swapEscrowFactoryV2 as Address,
        recoveryCommitment: swap.recoveryCommitment,
        relayerTip: swap.relayerTip,
        nonce: swap.nonce,
        daiForGas: swap.daiForGas,
        minEthForGas: swap.minEthForGas,
      },
    }),
    broadcasts: [built.broadcast],
  }
}

/**
 * The exit adapter of a relayed burn. Throws when the deployment serves no relayed withdrawal, or the burn is one that
 * a relay request cannot release.
 */
function relayedExitAdapter(
  tuple: WithdrawalDeployment,
  burn: PlannedBurn,
  options: WithdrawalOptions,
): Address {
  const adapter = relayExitAdapterOf(tuple)
  if (!adapter) throw new Error("The withdrawal deployment relays no withdrawal")
  // An escrow's factory returns without a revert while the escrow is unfunded, so a relayer would run the escrow's
  // request once, before the release, and never again.
  if (options.swap || options.escrow) {
    throw new WalletError("invariant", "a relayed burn pays no escrow")
  }
  // The portal pays the prover tip to the prover of the burn's epoch. A relayed burn pays for a fast proof with the
  // latency tip of its relay request.
  if ((burn.proverTip ?? 0n) !== 0n) {
    throw new WalletError("invariant", "a relayed burn offers no prover tip")
  }
  return adapter
}

/** A relayed burn that pays the plain withdrawal executor, or a vault move's `MultiStepExecutor`. */
async function planRelayedPayout(
  tuple: WithdrawalDeployment,
  burn: PlannedBurn,
  options: WithdrawalOptions,
  adapter: Address,
): Promise<PlannedPayout> {
  if (!tuple.plainWithdrawalExecutor) {
    throw new Error("The withdrawal deployment has no plain withdrawal executor")
  }
  const executor = EthAddress.fromString(tuple.plainWithdrawalExecutor)
  const plainWithdrawal = {
    executor,
    fee: await readPlainWithdrawalFee(options.l1, executor),
    relayed: true,
  }
  const relayExit = (paid: EthAddress): PlannedRelayExit => ({
    adapter,
    portal: tuple.portal as Address,
    executor: getAddress(paid.toString()),
  })
  if (!options.multiStep) {
    return {
      executor,
      plainWithdrawal,
      userPayload: plainUserPayload(burn.recipient, RELAYED_WITHDRAW_RELAYER_TIP),
      relayExit: relayExit(executor),
      memo: Buffer.alloc(0),
      broadcasts: [],
    }
  }
  assertVaultMove(burn, options, options.multiStep)
  const { operation } = options.multiStep
  // The adapter names no tip recipient, and the executor would send a tip to the zero address.
  if (decodeMultiStepPayload(operation.userPayload).relayerTip !== RELAYED_WITHDRAW_RELAYER_TIP) {
    throw new WalletError("invariant", "a relayed vault move offers no relayer tip")
  }
  return {
    executor: operation.executor,
    plainWithdrawal,
    userPayload: operation.userPayload,
    relayExit: relayExit(operation.executor),
    memo: operation.recoveryMemo ?? Buffer.alloc(0),
    broadcasts: [],
  }
}

/** A burn to its recipient through the deployment's stablecoin withdrawal executor. */
async function planStablecoinPayout(
  wallet: ObsidionWallet,
  service: ContractService,
  tuple: WithdrawalDeployment,
  burn: PlannedBurn,
  options: WithdrawalOptions,
  payout: StablecoinPayout,
  relayAdapter?: Address,
): Promise<PlannedPayout> {
  if (options.escrow || options.swap || options.multiStep) {
    throw new WalletError("invariant", "a stablecoin payout pays its recipient, not an escrow")
  }
  const { stablecoinWithdrawalExecutor, stablecoinWithdrawalSubsidy, l2Broadcaster } = tuple
  if (
    !stablecoinWithdrawalExecutor ||
    !stablecoinWithdrawalSubsidy ||
    !(l2Broadcaster || relayAdapter)
  ) {
    throw new Error(
      "The withdrawal deployment has no stablecoin withdrawal executor, subsidy or broadcaster",
    )
  }
  const [broadcaster, executor] = await Promise.all([
    relayAdapter ? undefined : registerBroadcaster(wallet, service, l2Broadcaster!),
    readStablecoinWithdrawalExecutor(
      options.l1,
      EthAddress.fromString(stablecoinWithdrawalExecutor),
      EthAddress.fromString(stablecoinWithdrawalSubsidy),
    ),
  ])
  // The request targets the executor's subsidy, as buildStablecoinWithdrawal's own request does. A relayed burn
  // broadcasts none: its relay request calls the portal through the exit adapter, past the subsidy.
  const finalizationRequest = broadcaster && {
    broadcaster,
    portal: EthAddress.fromString(tuple.portal),
    target: executor.subsidy,
    payoutToken: EthAddress.fromString(tuple.token),
  }
  const swapped = isSwappedPayout(payout)
    ? {
        ...(payout.route === "DAI" ? {} : { outputToken: OUTPUT_TOKENS[payout.route] }),
        minOut: payout.minOut,
        daiForGas: payout.daiForGas ?? 0n,
        recoveryAccount: EthAddress.fromString(payout.recovery.account),
        recoverySalt: payout.recovery.salt,
        recoveryMemo: encodeWithdrawalMemo({ stablecoin: { nonce: payout.nonce } }),
      }
    : { recoveryAccount: burn.recipient, recoverySalt: DAI_RECOVERY_SALT }
  const { operation } = buildStablecoinWithdrawal({
    from: burn.from,
    executor,
    recipient: burn.recipient,
    relayerTip: relayAdapter ? RELAYED_WITHDRAW_RELAYER_TIP : WITHDRAW_RELAYER_TIP,
    amount: burn.amount,
    proverTip: burn.proverTip ?? 0n,
    ...swapped,
    finalizationRequestBroadcastParams: finalizationRequest,
  })
  return {
    executor: executor.address,
    plainWithdrawal: {
      executor: executor.address,
      fee: executor.fee,
      ...(relayAdapter ? { relayed: true } : {}),
    },
    userPayload: operation.userPayload,
    ...(finalizationRequest ? { finalizationRequest } : {}),
    ...(relayAdapter
      ? {
          relayExit: {
            adapter: relayAdapter,
            portal: tuple.portal as Address,
            executor: getAddress(executor.address.toString()),
          },
        }
      : {}),
    memo: operation.recoveryMemo ?? Buffer.alloc(0),
    broadcasts: [],
  }
}

/** The withdrawal a contract's nested `withdraw` makes for `payout`, as its batch declares it. */
export function nestedWithdrawal(
  payout: PlannedPayout,
  burn: { from: AztecAddress; amount: bigint; proverTip: bigint },
): WithdrawOperation {
  return {
    kind: "withdraw",
    from: burn.from,
    executor: payout.executor,
    userPayload: payout.userPayload,
    amount: burn.amount,
    proverTip: burn.proverTip,
    buildFinalizationRequestCall:
      payout.finalizationRequest && finalizationRequestCallFor(payout.finalizationRequest),
    recoveryMemo: payout.memo,
  }
}

/** {@link planPayout} as a direct `withdraw` from `from`. */
export async function planWithdrawal(
  wallet: ObsidionWallet,
  service: ContractService,
  token: AztecAddress,
  burn: PlannedBurn & { authwitNonce?: Fr },
  options: WithdrawalOptions,
): Promise<PlannedWithdrawal> {
  const {
    executor,
    plainWithdrawal,
    userPayload,
    finalizationRequest,
    memo,
    broadcasts,
    relayExit,
  } = await planPayout(wallet, service, token, burn, options)
  return {
    operation: {
      kind: "withdraw",
      from: burn.from,
      executor,
      userPayload,
      amount: burn.amount,
      proverTip: burn.proverTip ?? 0n,
      buildFinalizationRequestCall:
        finalizationRequest && finalizationRequestCallFor(finalizationRequest),
      recoveryMemo: memo,
      authwitNonce: burn.authwitNonce,
    },
    plainWithdrawal,
    broadcasts,
    ...(relayExit ? { relayExit } : {}),
  }
}

/** Throws unless `move` is this burn's, alone, over a route through its executor's adapters. */
function assertVaultMove(
  burn: PlannedBurn,
  options: WithdrawalOptions,
  move: NonNullable<WithdrawalOptions["multiStep"]>,
): void {
  if (options.escrow || options.swap) {
    throw new WalletError("invariant", "a vault move's burn pays no escrow")
  }
  const { operation, executor } = move
  if (
    !operation.executor.equals(burn.recipient) ||
    !operation.from.equals(burn.from) ||
    operation.amount !== burn.amount ||
    operation.proverTip !== (burn.proverTip ?? 0n)
  ) {
    throw new WalletError("invariant", "the vault move was built for another burn")
  }
  assertRouteOnExecutor(
    {
      executor: operation.executor.toString() as Address,
      payload: decodeMultiStepPayload(operation.userPayload),
    },
    executor,
  )
}

async function currentDeployment(service: ContractService): Promise<WithdrawalDeployment> {
  const tuple = await service.oxideTuple()
  if (!tuple) throw new Error("The withdrawal deployment is unavailable")
  return tuple
}

/** The Broadcaster at `l2Broadcaster`, registered in the PXE, for building its calls. */
export async function registerBroadcaster(
  wallet: ObsidionWallet,
  service: ContractService,
  l2Broadcaster: string,
): Promise<BroadcasterContract> {
  const address = AztecAddress.fromStringUnsafe(l2Broadcaster)
  const artifact = await service.getArtifactForInstance(address, getBroadcasterArtifact)
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, address, () =>
    Promise.resolve(artifact),
  )
  return BroadcasterContract.at(address, artifact, wallet)
}
