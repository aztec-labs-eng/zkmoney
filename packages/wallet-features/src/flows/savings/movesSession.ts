import { Fr } from "@aztec-labs/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  holdingCatalog,
  type ExecutorHolding,
  type Holding,
  type OxideBridge,
  type SkyEscrowHolding,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  balanceScope,
  bindRail,
  derived,
  deriveSkyEscrowSalts,
  deriveVaultMoveSalts,
  executorMoveBurns,
  executorRoutes,
  heldShares,
  isMoveSettled,
  service,
  skyEscrowExecutors,
  skyEscrowMoveBurns,
  skyEscrowRoutes,
  TxInFlightError,
  WalletError,
  bestEffort,
  savingsHolding,
  type BalanceEntry,
  type BurnRequest,
  type BoundRail,
  type BurnResult,
  type L1Call,
  type MovePorts,
  type MoveRecord,
  type MovesAccount,
  type ReadonlyStore,
  type RecordSet,
  type Service,
  type WithdrawalRecord,
  type ChainReads,
  type withdrawalReads,
  type TokenServices,
  type ClaimSponsorDeps,
} from "@obsidion/front-core/headless"
import {
  RAIL_REGISTERED,
  buildBurnReleaseArgs,
  createWithdrawEventSource,
  nextOperationId,
  recoverVaultMoveBurns,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type RegisteredTeeSigner,
  type TokenService,
  WithdrawFinalizationError,
} from "@obsidion/sdk"
import { formatUnits, isAddressEqual, type Address, type Hex } from "viem"
import { runOperation } from "../../operations/operations"
import { flowCancelled } from "../../operations/flowCancelled"
import { assertWithinWithdrawalLimit, sharesBurnLimitProblem } from "../../limits/withdrawalLimit"
import { l2TokenService } from "../../token/l2TokenService"
import { l1PublicClient, portalContract } from "@obsidion/front-core/headless"
import { l1ExitChannel, walletRecoverer, type MoveSendWatch } from "../withdraw/swapRecovery"
import {
  noteSponsoredMine,
  runBurn,
  withdrawalOptions,
  type BurnSession,
  type RescanToken,
  type WithdrawSession,
} from "../withdraw/withdrawGateway"
import { moveSummary } from "./moveSummary"

const RETRY = { baseMs: 30_000, maxMs: 30_000 }

export type MovesSession = BurnSession &
  ClaimSponsorDeps["session"] &
  Pick<WithdrawSession, "auth" | "contractService" | "moves"> & {
    page: WithdrawSession["page"] & {
      chain: Pick<ChainReads, "holdingPrice"> &
        Pick<ReturnType<typeof withdrawalReads>, "executorPortalAt">
      tokenServices: TokenServices
    }
  }

export function movesPorts(
  session: MovesSession & {
    account: Service<ObsidionAccount>
    token: Service<TokenService>
    balances: ReadonlyStore<RecordSet<BalanceEntry>>
    sighted: ReadonlyStore<boolean>
  },
): Service<MovePorts<MoveSendWatch>> {
  const { wallet, account, token, contractService, page } = session
  return service(
    "movePorts",
    { from: [wallet, account, token, contractService], retry: RETRY },
    async ([wallet, account, main, contractService], signal) => {
      const [deployment, pinned, secret] = await Promise.all([
        page.chain.holdings.read(signal),
        page.chain.oxideTuple.read(signal),
        session.auth.getSecretKey(),
      ])
      if (!secret) throw new WalletError("account.locked", "moves need the unlocked key")
      const sky = deployment.holdings.filter(isSky)
      const executorHoldings = onExecutor(deployment.holdings)
      const { holdings: listed } = holdingCatalog(deployment, page.config.holdings)
      const l1 = l1PublicClient(page.config)
      const routes = {
        sky: () => skyEscrowRoutes({ l1 }),
        executor: () => executorRoutes({ l1, eth: { chainId: BigInt(page.config.l1ChainId) } }),
      }
      const rails = liveMoveRails(deployment.holdings, listed, routes, {
        moves: session.moves.view,
        balances: session.balances,
        sighted: session.sighted,
        scope: balanceScope(page.config.network, account.getCompleteAddress().toString()),
      })
      const { account: recoveryAccount } = await walletRecoverer(session, l1)
      return {
        rails,
        account: browserAccount(
          {
            session,
            wallet,
            account,
            main,
            contractService,
            sky,
            executorHoldings,
            recoveryAccount,
          },
          secret,
          pinned.portal,
        ),
      }
    },
  )
}

const isSky = (holding: { rail: string }): holding is SkyEscrowHolding =>
  holding.rail === "skyEscrow"

const isVault = (holding: { rail: string }): holding is ExecutorHolding =>
  holding.rail === "executor"

const onExecutor = (holdings: readonly Holding[]): ExecutorHolding[] => [
  ...holdings.filter(isVault),
  ...holdings.filter(isSky).flatMap((holding) => holding.executorView ?? []),
]

type RailRoutes = {
  sky: () => ReturnType<typeof skyEscrowRoutes>
  executor: () => ReturnType<typeof executorRoutes>
}

export function moveRails(
  holdings: readonly Holding[],
  listed: readonly Holding[],
  routes: RailRoutes,
  holdsOnExecutor: boolean,
): BoundRail[] {
  const ids = new Set(listed.map((h) => h.id))
  const sky = bindRail({ routes: routes.sky(), holdings: holdings.filter(isSky), listed: ids })
  const executor = onExecutor(holdings)
  if (!executor.some((holding) => ids.has(holding.id)) && !holdsOnExecutor) return [sky]
  return [bindRail({ routes: routes.executor(), holdings: executor, listed: ids }), sky]
}

const holdsOnExecutor = (
  executorHoldings: readonly ExecutorHolding[],
  moves: readonly MoveRecord[],
  balances: RecordSet<BalanceEntry>,
  scope: string,
) =>
  moves.some((move) => move.rail === "executor" && !isMoveSettled(move)) ||
  executorHoldings.some((holding) => (heldShares(balances, scope, holding.l2Token) ?? 0n) > 0n)

const once = <T>(build: () => T): (() => T) => {
  let built: T | undefined
  return () => (built ??= build())
}

export function liveMoveRails(
  holdings: readonly Holding[],
  listed: readonly Holding[],
  routes: RailRoutes,
  account: {
    moves: ReadonlyStore<RecordSet<MoveRecord>>
    balances: ReadonlyStore<RecordSet<BalanceEntry>>
    sighted: ReadonlyStore<boolean>
    scope: string
  },
): ReadonlyStore<readonly BoundRail[]> {
  const executorHoldings = onExecutor(holdings)
  const held = derived(
    [account.moves, account.balances, account.sighted],
    (moves, balances, sighted) =>
      (sighted && executorHoldings.length > 0) ||
      holdsOnExecutor(executorHoldings, moves.records, balances, account.scope),
  )
  const ports = { sky: once(routes.sky), executor: once(routes.executor) }
  return derived([held], (holds) => moveRails(holdings, listed, ports, holds))
}

const skyExecutorReads = (
  chain: Pick<MovesSession["page"]["chain"], "executorPortalAt" | "withdrawalExecutorAt">,
  sky: readonly SkyEscrowHolding[],
) =>
  skyEscrowExecutors(
    {
      portalOf: (executor) => chain.executorPortalAt(executor).read(),
      executor: (address, kind) => chain.withdrawalExecutorAt(address, kind).read(),
    },
    sky,
  )

export async function shareRescanTokens(
  page: Pick<MovesSession["page"], "chain" | "tokenServices">,
  account: ObsidionAccount,
): Promise<RescanToken[]> {
  const sky = (await page.chain.holdings.read()).holdings.filter(isSky)
  const readExecutor = skyExecutorReads(page.chain, sky)
  const held = new Map(sky.map((h) => [h.held.l2Token.toLowerCase(), h.held]))
  return Promise.all(
    [...held.values()].map(async (bridge) => ({
      tokenService: await l2TokenService(page, account, bridge.l2Token),
      tuple: bridge.tuple,
      readExecutor,
    })),
  )
}

interface AccountParts {
  session: MovesSession
  wallet: ObsidionWallet
  account: ObsidionAccount
  main: TokenService
  contractService: ContractService
  sky: readonly SkyEscrowHolding[]
  executorHoldings: readonly ExecutorHolding[]
  recoveryAccount: Address
}

function browserAccount(
  parts: AccountParts,
  secret: Parameters<typeof deriveSkyEscrowSalts>[0],
  mainPortal: string,
): MovesAccount<MoveSendWatch> {
  const { session, wallet, account, main, sky, executorHoldings } = parts
  const { page } = session
  const l1 = l1PublicClient(page.config)
  const onMain = (bridge: OxideBridge) =>
    isAddressEqual(bridge.portal as Address, mainPortal as Address)
  const tokenOf = async (bridge: OxideBridge) =>
    onMain(bridge) ? main : l2TokenService(page, account, bridge.l2Token)
  const readExecutor = skyExecutorReads(page.chain, sky)

  const burn = async (request: BurnRequest, signal?: AbortSignal): Promise<BurnResult> => {
    const { source, amount, direction } = request
    const holding = [...sky, ...executorHoldings].find((h) => h.id === request.holdingId)
    const price =
      direction === "out" && holding
        ? await bestEffort("unknown", page.chain.holdingPrice(holding).read())
        : undefined
    const vaultSwapping = request.intoHoldingId !== undefined
    const summary = moveSummary(vaultSwapping ? "vaultSwap" : direction, amount, price)
    const input = { operationId: request.operationId, flow: "savings" as const, summary }
    return runOperation(session, flowCancelled(session.page.platform), input, async (op) => {
      const sourceToken = await tokenOf(source)
      if (!onMain(source)) sourceToken.setTeeSigner(await connectSigner(session, source.l2Token))
      const cap = await page.chain.txAmountCap(source.portal as Address).read()
      if (direction === "in") assertWithinWithdrawalLimit(amount, cap)
      else if (sharesBurnLimitProblem(amount, cap))
        throw new WalletError("move.overNetworkLimit", `${amount} over ${cap}`)
      if ((await sourceToken.getBalance()) < amount) throw new WalletError("move.overspent")
      const kit = { ...parts, tokenService: main }
      const sponsor = await kit.session.page.sponsors.context(kit, RAIL_REGISTERED)
      const tokenInfo = await sourceToken.fetchTokenInformation()
      const options = withdrawalOptions(page.chain.l1Client(), source.tuple)
      const { multiStep } = request.withdrawal
      if (!multiStep) throw new WalletError("invariant", "a move's burn pays no executor route")
      const { record, result } = await runBurn({
        op,
        session,
        localId: request.withdrawalLocalId,
        record: {
          recipient: request.target,
          recipientProvenance: "saved-recipient",
          recipientAlias: direction === "in" || vaultSwapping ? "Savings" : "Main Account",
          amount: formatUnits(amount, tokenInfo.decimals),
          rawAmount: amount.toString(),
          relayerTip: request.releaseTip.toString(),
          tokenSymbol: tokenInfo.symbol,
          tokenDecimals: tokenInfo.decimals,
          phase: "submitting",
          startTime: page.now(),
          deployment: {
            portal: source.portal as Hex,
            l2Token: source.l2Token,
            executor: multiStep.executor.address as Hex,
          },
          vaultMove: { holdingId: request.holdingId, nonce: request.nonce },
        },
        burn: (_record, stamp) => {
          if (signal?.aborted) throw new WalletError("aborted", "Cancelled")
          return sourceToken.exitToL1PrivateSponsored(
            EthAddress.fromString(request.target),
            amount.toString(),
            sponsor,
            {
              operationId: request.operationId,
              userAccount: account,
              useRawAmount: true,
              withdrawal: { ...options, ...request.withdrawal },
              onTxHash: stamp,
            },
          )
        },
      })
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
      if (!result) throw new TxInFlightError(record.l2TxHash ?? "", "burn sent, not yet mined")
      noteSponsoredMine(kit, sponsor)
      return { txHash: result.txHash, blockNumber: result.blockNumber }
    })
  }

  const sendL1 = async (
    call: L1Call | ((target: Address) => Promise<L1Call>),
    title: string,
    paid: { label: string; address: Address },
    watch?: MoveSendWatch,
  ) => {
    const channel = await l1ExitChannel(session, title, paid, watch)
    const { to, data } = typeof call === "function" ? await call(channel.target) : call
    const txHash = await channel.sendTransaction(to, data)
    if (!(await channel.waitForReceipt(txHash)))
      throw new WalletError("tx.failed", `${title}: ${txHash} reverted`)
    return txHash
  }

  return {
    address: account.getAddress(),
    recoveryAccount: parts.recoveryAccount,
    recovery: {
      sign: async (digest) => {
        const { account: signer, signAccount } = await walletRecoverer(session, l1)
        return signAccount(signer, digest)
      },
      send: (call, to, watch) =>
        sendL1(call, "Recover your zk.money move", { label: "Recovered to", address: to }, watch),
    },
    runRoute: (call, target, watch) =>
      sendL1(call, "Run your zk.money move", { label: "Escrow", address: target }, watch),
    sendRelease: (build, watch) =>
      sendL1(
        build,
        "Release your zk.money move",
        { label: "Tip to", address: parts.recoveryAccount },
        watch,
      ),
    salts: (nonce, rail) =>
      rail === "skyEscrow"
        ? deriveSkyEscrowSalts(secret, nonce)
        : deriveVaultMoveSalts(secret, nonce),
    balance: async (bridge) => (await tokenOf(bridge)).getBalance(),
    burn,
    messageReady: (messageKey) => isL1ToL2MessageReady(wallet.node, Fr.fromHexString(messageKey)),
    async claim(bridge, deposit, signal) {
      signal?.throwIfAborted()
      await (
        await tokenOf(bridge)
      ).ensureSweptDeposit({
        inboxIndex: deposit.inboxIndex,
        amount: deposit.amount,
        recipient: account.getAddress(),
        sharedSecretSalt: deposit.secret,
      })
    },
    async moveBurns(bridge, rail) {
      await (await tokenOf(bridge)).getTokenContract()
      const portal = await portalContract(l1, bridge.portal as Address).getPortalDomain()
      const owner = account.getAddress()
      const source = createWithdrawEventSource({
        wallet,
        portal,
        accountAddress: owner.toString(),
        readExecutor,
      })
      const range = { fromBlock: 1, toBlockExclusive: (await source.headBlock()) + 1 }
      if (rail === "executor") {
        const executors = [...new Set(executorHoldings.map((h) => h.executor.address as Address))]
        const scan = await recoverVaultMoveBurns({ wallet, portal, owner, executors, ...range })
        return executorMoveBurns(scan, source.blockTimestampMs)
      }
      const factories = sky.map((h) => h.escrow.factory as Address)
      return skyEscrowMoveBurns(source, { factories, ...range })
    },
    async releaseArgs({ txHash, source, executor }, tipRecipient) {
      await (await tokenOf(source)).getTokenContract()
      const [portal, signer] = await Promise.all([
        portalContract(l1, source.portal as Address).getPortalDomain(),
        connectSigner(session, source.l2Token),
      ])
      try {
        return await buildBurnReleaseArgs(
          { node: wallet.node, wallet, signer, portal, executor, l1 },
          { burnTxHash: txHash as Hex, owner: account.getAddress(), tipRecipient },
        )
      } catch (error) {
        if (!(error instanceof WithdrawFinalizationError)) throw error
        const code =
          error.reason === "enclave-unavailable"
            ? "move.signerUnreachable"
            : error.reason === "not-yet-finalizable"
            ? "move.notProven"
            : "move.noRecovery"
        throw new WalletError(code, `${txHash}: ${error.reason}`, { cause: error })
      }
    },
  }
}

async function connectSigner(session: Pick<WithdrawSession, "page">, l2Token: string) {
  try {
    return await session.page.chain.teeSignerOfToken(l2Token)
  } catch (cause) {
    throw new WalletError("move.signerUnreachable", l2Token, { cause })
  }
}

export async function moveFinalizeDeployment(
  session: Pick<WithdrawSession, "page">,
  burn: Pick<WithdrawalRecord, "deployment">,
): Promise<{ tuple: OxideEnvTuple; signer: RegisteredTeeSigner }> {
  const { chain, config } = session.page
  const portal = burn.deployment?.portal
  const deployment = await chain.holdings.read()
  const held = portal
    ? deployment.holdings.find((h) => isAddressEqual(h.held.portal as Address, portal))
    : savingsHolding(deployment, config.holdings)
  const tuple = held ? held.held.tuple : portal && (await chain.portalTuple(portal).read())
  if (!tuple) throw new WalletError("invariant", "a move out's burn names no deployment")
  return { tuple, signer: await connectSigner(session, tuple.l2Token) }
}

export const moveOperationId = (): string => nextOperationId("withdraw")
