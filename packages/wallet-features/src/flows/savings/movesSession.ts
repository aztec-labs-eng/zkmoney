/**
 * The session's moves ports: the executor rail, when the profile lists a holding or the account
 * holds one, over the pinned deployment's holdings, and this browser's account. Each burn runs as
 * one user operation through the withdrawal burn sequence.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { holdingCatalog, type Holding, type OxideBridge } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  assertReleaseCovered,
  balanceScope,
  bindRail,
  derived,
  deriveVaultMoveSalts,
  executorMoveBurns,
  executorRoutes,
  heldShares,
  isMoveSettled,
  readReleaseOffer,
  releaseCharge,
  service,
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
  type TokenServices,
  type ClaimSponsorDeps,
} from "@obsidion/front-core/headless"
import {
  RAIL_REGISTERED,
  blockTimestampMs,
  buildBurnReleaseArgs,
  nextOperationId,
  readClaimFpcAllowance,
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
  type BurnSession,
  type WithdrawSession,
} from "../withdraw/withdrawGateway"
import { moveSummary } from "./moveSummary"

const RETRY = { baseMs: 30_000, maxMs: 30_000 }

export type MovesSession = BurnSession &
  ClaimSponsorDeps["session"] &
  Pick<WithdrawSession, "auth" | "contractService" | "moves"> & {
    page: WithdrawSession["page"] & {
      chain: Pick<ChainReads, "holdingPrice">
      tokenServices: TokenServices
    }
  }

/**
 * The account's moves ports, once its wallet is up. A locked key fails the build, which retries.
 * `readAllowance` is the chain read of the rail's allowance, which tests replace.
 */
export function movesPorts(
  session: MovesSession & {
    account: Service<ObsidionAccount>
    token: Service<TokenService>
    /** The balance store's reads, share tokens among them. */
    balances: ReadonlyStore<RecordSet<BalanceEntry>>
    /** Whether the account's withdrawal rescan sighted a burn the moves engine may own. */
    sighted: ReadonlyStore<boolean>
  },
  readAllowance = readClaimFpcAllowance,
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
      const { holdings } = deployment
      const { holdings: listed } = holdingCatalog(deployment, page.config.holdings)
      const l1 = l1PublicClient(page.config)
      const routes = () => executorRoutes({ l1 })
      const rails = liveMoveRails(holdings, listed, routes, {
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
            holdings,
            recoveryAccount,
            readAllowance,
          },
          secret,
          pinned.portal,
        ),
      }
    },
  )
}

type ExecutorRoutes = ReturnType<typeof executorRoutes>

/**
 * The rails the session binds: the executor's, only when the profile lists a holding or the account
 * `holds` one, so a session with neither builds no executor port and makes no executor read. Only a
 * listed holding takes a move in: an unlisted vault's funds can only leave.
 */
export function moveRails(
  holdings: readonly Holding[],
  listed: readonly Holding[],
  routes: () => ExecutorRoutes,
  holds: boolean,
): BoundRail[] {
  const ids = new Set(listed.map((h) => h.id))
  if (!holdings.some((holding) => ids.has(holding.id)) && !holds) return []
  return [bindRail({ routes: routes(), holdings, listed: ids })]
}

/** Whether the account has an unfinished move, or shares of one of `holdings`. */
const holdsShares = (
  holdings: readonly Holding[],
  moves: readonly MoveRecord[],
  balances: RecordSet<BalanceEntry>,
  scope: string,
) =>
  moves.some((move) => !isMoveSettled(move)) ||
  holdings.some((holding) => (heldShares(balances, scope, holding.l2Token) ?? 0n) > 0n)

/** Builds a port once, on first use. */
const once = <T>(build: () => T): (() => T) => {
  let built: T | undefined
  return () => (built ??= build())
}

/**
 * `moveRails`, rebound when whether the account holds a holding changes: a vault the profile stops
 * listing keeps its rail while a move is unfinished or its shares are held. `sighted` binds it too
 * when the deployment has one, so a fresh device's replay rebuilds the move.
 */
export function liveMoveRails(
  holdings: readonly Holding[],
  listed: readonly Holding[],
  routes: () => ExecutorRoutes,
  account: {
    moves: ReadonlyStore<RecordSet<MoveRecord>>
    balances: ReadonlyStore<RecordSet<BalanceEntry>>
    sighted: ReadonlyStore<boolean>
    scope: string
  },
): ReadonlyStore<readonly BoundRail[]> {
  const held = derived(
    [account.moves, account.balances, account.sighted],
    (moves, balances, sighted) =>
      (sighted && holdings.length > 0) ||
      holdsShares(holdings, moves.records, balances, account.scope),
  )
  const port = once(routes)
  return derived([held], (holds) => moveRails(holdings, listed, port, holds))
}

interface AccountParts {
  session: MovesSession
  wallet: ObsidionWallet
  account: ObsidionAccount
  /** The session's Main token, wired with its co-signer. */
  main: TokenService
  contractService: ContractService
  holdings: readonly Holding[]
  recoveryAccount: Address
  /** The chain read of the allowance that pays a move's release. */
  readAllowance: typeof readClaimFpcAllowance
}

function browserAccount(
  parts: AccountParts,
  secret: Parameters<typeof deriveVaultMoveSalts>[0],
  mainPortal: string,
): MovesAccount<MoveSendWatch> {
  const { session, wallet, account, main, holdings } = parts
  const { page } = session
  const l1 = l1PublicClient(page.config)
  const onMain = (bridge: OxideBridge) =>
    isAddressEqual(bridge.portal as Address, mainPortal as Address)
  const tokenOf = async (bridge: OxideBridge) =>
    onMain(bridge) ? main : l2TokenService(page, account, bridge.l2Token)

  const burn = async (request: BurnRequest, signal?: AbortSignal): Promise<BurnResult> => {
    const { source, amount, direction } = request
    const holding = holdings.find((h) => h.id === request.holdingId)
    const price =
      direction === "out" && holding
        ? await bestEffort("unknown", page.chain.holdingPrice(holding).read())
        : undefined
    const vaultSwapping = request.intoHoldingId !== undefined
    const summary = moveSummary(vaultSwapping ? "vaultSwap" : direction, amount, price)
    const input = { operationId: request.operationId, flow: "savings" as const, summary }
    return runOperation(session, flowCancelled(session.page.platform), input, async (op) => {
      const sourceToken = await tokenOf(source)
      // Only a burn out of Savings needs the co-signer.
      if (!onMain(source)) sourceToken.setTeeSigner(await connectSigner(session, source.l2Token))
      const cap = await page.chain.txAmountCap(source.portal as Address).read()
      if (direction === "in") assertWithinWithdrawalLimit(amount, cap)
      else if (sharesBurnLimitProblem(amount, cap))
        throw new WalletError("move.overNetworkLimit", `${amount} over ${cap}`)
      if ((await sourceToken.getBalance()) < amount) throw new WalletError("move.overspent")
      const kit = { ...parts, tokenService: main }
      const sponsor = await kit.session.page.sponsors.context(kit, RAIL_REGISTERED)
      const release = await readReleaseOffer(
        { wallet, chain: page.chain },
        source.portal as Address,
      )
      const withdrawal = { tuple: source.tuple, ...request.withdrawal, release }
      const recipient = EthAddress.fromString(request.target)
      const charged = { from: account.getAddress(), recipient, amount }
      // Before the seed and the passkey: a move the allowance cannot release leaves nothing behind.
      const charge = releaseCharge(wallet, sponsor, source.tuple, charged, withdrawal)
      await assertReleaseCovered(kit, sponsor, charge, parts.readAllowance)
      const tokenInfo = await sourceToken.fetchTokenInformation()
      const { multiStep } = request.withdrawal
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
          withdrawalFee: request.fee.toString(),
          measuredRelease: multiStep.measured,
          tokenSymbol: tokenInfo.symbol,
          tokenDecimals: tokenInfo.decimals,
          phase: "submitting",
          startTime: page.now(),
          deployment: {
            portal: source.portal as Hex,
            l2Token: source.l2Token,
            executor: multiStep.executor.address as Hex,
          },
          vaultMove: { nonce: request.nonce },
        },
        burn: (_record, stamp) => {
          // Only here: past the proof the burn is away, and a cancel would erase a real move.
          // The burn sequence reads the detail as a cancel, and drops the seed.
          if (signal?.aborted) throw new WalletError("aborted", "Cancelled")
          return sourceToken.exitToL1PrivateSponsored(recipient, amount.toString(), sponsor, {
            operationId: request.operationId,
            userAccount: account,
            useRawAmount: true,
            withdrawal,
            onTxHash: stamp,
          })
        },
      })
      // Sent, not yet mined: the chain settles it, and the move follows its record.
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
      if (!result) throw new TxInFlightError(record.l2TxHash ?? "", "burn sent, not yet mined")
      noteSponsoredMine(kit, sponsor)
      return { txHash: result.txHash, blockNumber: result.blockNumber }
    })
  }

  /** Sends `call`, or the call `call` builds for the channel's `target`, which takes a release's tip. */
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
    // The desktop helper page picks its account after the call is built, so the tip goes to the
    // recovery account there.
    sendRelease: (build, watch) =>
      sendL1(
        build,
        "Release your zk.money move",
        { label: "Tip to", address: parts.recoveryAccount },
        watch,
      ),
    salts: (nonce) => deriveVaultMoveSalts(secret, nonce),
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
    async moveBurns(bridge) {
      // The PXE reads the token's events only once its contract is registered.
      await (await tokenOf(bridge)).getTokenContract()
      const portal = await portalContract(l1, bridge.portal as Address).getPortalDomain()
      const owner = account.getAddress()
      const { node } = wallet
      const range = { fromBlock: 1, toBlockExclusive: Number(await node.getBlockNumber()) + 1 }
      const executors = [...new Set(holdings.map((h) => h.executor.address as Address))]
      const scan = await recoverVaultMoveBurns({ wallet, portal, owner, executors, ...range })
      return executorMoveBurns(scan, (block) => blockTimestampMs(node, block))
    },
    // Built as finalizing the burn by hand builds its call.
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

/** The co-signer of the deployment holding `l2Token`, which a burn out of it needs. */
async function connectSigner(session: Pick<WithdrawSession, "page">, l2Token: string) {
  try {
    return await session.page.chain.teeSignerOfToken(l2Token)
  } catch (cause) {
    throw new WalletError("move.signerUnreachable", l2Token, { cause })
  }
}

/**
 * What finalizing a move out's burn by hand runs on: the burn's own deployment, which an older move
 * keeps after Savings moves to a new portal, and its co-signer.
 */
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

/** A move's operation id: one per `add` or `withdraw`. */
export const moveOperationId = (): string => nextOperationId("withdraw")
