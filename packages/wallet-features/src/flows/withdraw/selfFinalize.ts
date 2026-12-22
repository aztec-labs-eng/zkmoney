import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"
import { displayTokenSymbol } from "@obsidion/core/constants"
import { diagnosticText, type ErrorCode } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { BaseError, ExecutionRevertedError, type Address, type Hex, type PublicClient } from "viem"
import {
  buildWithdrawFinalizationCall,
  isWithdrawalSpent,
  WithdrawFinalizationError,
  type PortalDomain,
  type RegisteredTeeSigner,
  type WithdrawFinalizationCall,
  type WithdrawFinalizationFailure,
} from "@obsidion/sdk"
import {
  bestEffort,
  canBuildRelease,
  resolveWithdrawalWiring,
  WalletError,
  withdrawalRecipients,
  type WithdrawalRecord,
  type Withdrawals,
  type WithdrawalWiring,
  type L1ExitChannel,
  type L1ExitStage,
  type PageChainConfig,
} from "@obsidion/front-core/headless"
import type { WithdrawSession } from "./withdrawGateway"

export interface FinalizeWallet {
  node: AztecNode
  signer: RegisteredTeeSigner
  wallet?: Pick<Wallet, "getPrivateEvents">
  owner?: AztecAddress
}

export interface FinalizeReady {
  wallet: boolean
  account: boolean
  signer: boolean
}

export async function finalizeWalletFor(
  session: Pick<WithdrawSession, "wallet" | "account" | "teeSigner" | "page">,
  record: WithdrawalRecord,
  ready: FinalizeReady,
  own?: { signer: RegisteredTeeSigner },
): Promise<FinalizeWallet | null> {
  const account = ready.account ? session.account : undefined
  const l2Token = record.deployment?.l2Token
  if (!ready.wallet || !(account || record.finalizationRequest)) return null
  if (!own?.signer && !l2Token && !ready.signer) return null
  const [built, unlocked, signer] = await Promise.all([
    session.wallet.ready(),
    account?.ready(),
    own?.signer ??
      (l2Token ? session.page.chain.teeSignerOfToken(l2Token) : session.teeSigner.ready()),
  ])
  return {
    node: built.node,
    signer,
    ...(unlocked ? { wallet: built, owner: unlocked.getAddress() } : {}),
  }
}

export type FinalizationBuilder = (
  burnTxHash: Hex,
  tipRecipient: Address,
) => Promise<WithdrawFinalizationCall>

export interface SelfFinalizeDeps {
  channel: L1ExitChannel
  build: FinalizationBuilder
  portal: Address
  l1: PublicClient
  store: Pick<Withdrawals, "apply" | "get">
  isSpent?: typeof isWithdrawalSpent
}

export function walletFinalizationBuilder(
  wallet: FinalizeWallet,
  ctx: {
    portal: PortalDomain
    executor: Hex
    l1: PublicClient
    finalizationRequest?: Hex
  },
): FinalizationBuilder {
  const { finalizationRequest } = ctx
  const { owner } = wallet
  const deps = {
    node: wallet.node,
    wallet: wallet.wallet,
    signer: wallet.signer,
    portal: ctx.portal,
    executor: ctx.executor,
    l1: ctx.l1,
  }
  return (burnTxHash, tipRecipient) =>
    buildWithdrawFinalizationCall(
      deps,
      finalizationRequest
        ? { burnTxHash, finalizationRequest, tipRecipient }
        : { burnTxHash, owner: owner!, tipRecipient },
    )
}

export async function selfFinalizeWithdrawal(
  record: WithdrawalRecord,
  deps: SelfFinalizeDeps,
): Promise<Hex> {
  if (!record.l2TxHash) throw new WalletError("withdraw.notSubmitted", record.localId)
  const isSpent = deps.isSpent ?? isWithdrawalSpent
  if (record.withdrawalId && (await isSpent(deps.l1, deps.portal, record.withdrawalId))) {
    throw new WalletError("withdraw.alreadyReleased", record.withdrawalId)
  }

  let call
  try {
    call = await deps.build(record.l2TxHash, deps.channel.target)
  } catch (err) {
    if (!(err instanceof WithdrawFinalizationError)) throw err
    throw new WalletError(FINALIZATION_FAILURES[err.reason], undefined, { cause: err })
  }

  const reverted = async (detail: string) =>
    (await bestEffort("withdraw.releaseUnread", isSpent(deps.l1, deps.portal, call.withdrawalId)))
      ? new WalletError("withdraw.alreadyReleased", call.withdrawalId)
      : new WalletError("withdraw.finalizeReverted", detail)
  let hash: Hex
  try {
    hash = await deps.channel.sendTransaction(call.to, call.data)
  } catch (err) {
    const revert = err instanceof BaseError && err.walk((e) => e instanceof ExecutionRevertedError)
    if (!(revert instanceof ExecutionRevertedError)) throw err
    throw await reverted(diagnosticText(revert, "details"))
  }
  if (!(await deps.channel.waitForReceipt(hash)))
    throw await reverted(`finalization ${hash} reverted`)
  const current = (await deps.store.get(record.l2TxHash)) ?? record
  await deps.store.apply(record.l2TxHash, {
    type: "patch",
    fields: {
      phase: current.phase,
      finalizeTxHash: hash,
      reorgEpoch: current.reorgEpoch,
    },
  })
  return hash
}

const FINALIZATION_FAILURES: Readonly<Record<WithdrawFinalizationFailure, ErrorCode>> = {
  "already-finalized": "withdraw.alreadyReleased",
  "not-yet-finalizable": "withdraw.notFinalizable",
  "enclave-unavailable": "withdraw.enclaveUnreachable",
}

export interface SelfFinalizeOptions {
  from?: Hex
  tuple?: OxideEnvTuple
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
  session: Pick<WithdrawSession, "withdrawals" | "page">
  stubBuilder?: (portal: Address) => Promise<FinalizationBuilder | undefined>
}

export async function finalizeChannel(params: {
  config: Pick<PageChainConfig, "l1ChainId">
  record: Pick<
    WithdrawalRecord,
    "recipient" | "amount" | "tokenSymbol" | "swapOutput" | "swapEscrow"
  >
  publicClient: PublicClient
  opts: SelfFinalizeOptions
}): Promise<L1ExitChannel> {
  const { config, record, opts } = params
  const { l1 } = opts.session.page.platform
  if (!l1.viaHelperPage()) return await l1.walletChannel({ from: opts.from, onStage: opts.onStage })
  const { final, viaEscrow } = withdrawalRecipients(record)
  return l1.helperPageChannel({
    destination: final,
    chainId: config.l1ChainId,
    publicClient: params.publicClient,
    display: {
      title: "Finalize your zk.money withdrawal",
      lines: [
        ["Amount", `${record.amount} ${displayTokenSymbol(record.tokenSymbol)}`],
        viaEscrow ? ["Released to", `Swap escrow for ${final}`] : ["Recipient", final],
      ],
    },
    onHelperOpened: opts.onHelperOpened,
    onStage: opts.onStage,
  })
}

export async function selfFinalize(
  record: WithdrawalRecord,
  wallet: FinalizeWallet | null,
  opts: SelfFinalizeOptions,
): Promise<Hex> {
  const { config, chain } = opts.session.page
  const publicClient = chain.l1Client()
  const wiring =
    recordWiring(record) ??
    legacyWiring(record, resolveWithdrawalWiring(opts.tuple ?? (await chain.oxideTuple.read())))
  if (!wiring) throw new WalletError("withdraw.finalizeUnavailable", record.localId)
  if (!canBuildRelease(record)) throw new WalletError("withdraw.linkRelayerOnly", record.localId)
  const ctx = { portal: wiring.portal, l1: publicClient }
  const build =
    (await opts.stubBuilder?.(wiring.portal)) ??
    walletFinalizationBuilder(needWallet(wallet), {
      portal: await chain.portalDomain(wiring.portal).read(),
      executor: wiring.plainWithdrawalExecutor,
      l1: publicClient,
      finalizationRequest: record.finalizationRequest,
    })
  const channel = await finalizeChannel({ config, record, publicClient, opts })

  return await selfFinalizeWithdrawal(record, {
    channel,
    build,
    ...ctx,
    store: opts.session.withdrawals,
  })
}

function recordWiring(record: WithdrawalRecord): WithdrawalWiring | null {
  const deployment = record.deployment
  if (!deployment?.executor) return null
  return {
    portal: deployment.portal,
    l2Token: deployment.l2Token,
    plainWithdrawalExecutor: deployment.executor,
  }
}

function legacyWiring(
  record: WithdrawalRecord,
  listed: WithdrawalWiring | null,
): WithdrawalWiring | null {
  const portal = record.deployment?.portal
  if (listed && portal && portal.toLowerCase() !== listed.portal.toLowerCase()) {
    throw new WalletError("withdraw.earlierDeployment", portal)
  }
  return listed
}

function needWallet(wallet: FinalizeWallet | null): FinalizeWallet {
  if (!wallet) throw new WalletError("account.unlockWithPasskey")
  return wallet
}
