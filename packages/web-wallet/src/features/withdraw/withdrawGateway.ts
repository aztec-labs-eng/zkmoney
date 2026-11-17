/**
 * The L2→L1 withdrawal rail for the browser, composing the shared machinery
 * (`TokenService.exitToL1PrivateSponsored`, the session's withdrawal store and
 * tracker, `resolveWithdrawalWiring`) over browser collaborators. The burn is
 * ClaimFPC-sponsored — web has no fee service, so the FPC batch is the only fee
 * rail — and finalization is oxide's headless relayer: once the burn is mined
 * this module only wakes the session's withdrawal tracker.
 *
 * The tracker reads the L1 through sdk readers over the tuple's portal
 * (`PageChain.withdrawalRails`); front-core originates no contract call.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, Hex } from "viem"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  createWithdrawEventSource,
  nextOperationId,
  planSwapOnWithdraw,
  predictAccountAddress,
  type ClaimSponsorContext,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
  type WithdrawalExecutor,
} from "@obsidion/sdk"
import {
  burnContext,
  deriveBootstrapKey,
  deriveSwapEscrowRecoverySalt,
  rebuildWithdrawals,
  resolveWithdrawalWiring,
  runSponsoredBurn,
  task,
  within,
  WalletError,
  RAIL_REGISTERED,
  withdrawalExecutorFee,
  runOperation,
  type OperationHandle,
} from "@obsidion/front-core"
import type {
  SwapCommit,
  SwapOnWithdrawLeg,
  Task,
  WithdrawKit,
  WithdrawStage,
  WithdrawalRescanDeps,
  AddressScreener,
  FieldLike,
  WithdrawalRecord,
  Withdrawals,
  Service,
} from "@obsidion/front-core"
import { requireTupleField } from "@obsidion/front-core"
import { l1PublicClient } from "../../config/oxideTuple"
import { portalDomainOfToken } from "@obsidion/front-core"
import { usdBalance } from "../../ui/format"
import { accountKitOf, type AccountKit, type Session } from "../../session/session"
import { claimSponsorContext, noteSubscribed } from "../registration/claimSponsorship"
import { assertWithinWithdrawalLimit } from "../limits/withdrawalLimit"
import type { WithdrawalReceiveAsset } from "./withdrawAssets"
import type { PageChain } from "../../session/pageChain"

const RESCAN_BACKOFF = { baseMs: 30_000, maxMs: 10 * 60_000 }

/** A token whose recovery events the rescan rebuilds burns from. */
export interface RescanToken {
  tokenService: Pick<TokenService, "fetchTokenInformation" | "getTokenContract">
  /** The deployment the token belongs to, stamped on its rebuilt records; Main's live one when absent. */
  tuple?: OxideEnvTuple
  /** Reads the terms of an executor the token's burns name; as a plain executor's when absent. */
  readExecutor?: (executor: Address) => Promise<WithdrawalExecutor>
  /** What the console calls this scan; the token's own symbol when absent. */
  label?: string
  /** The scan may not read every executor: the pass runs, then fails, so a later call scans again. */
  partial?: boolean
}

/** What a session's rescans read and write beside the wallet and account each call names. */
export interface RescanDeps
  extends Pick<WithdrawalRescanDeps, "keep" | "chainName">,
    Pick<Parameters<typeof createWithdrawEventSource>[0], "onSighted"> {
  store: Withdrawals
  /** Main's deployment, for a token that names none. */
  deployment(): Promise<OxideEnvTuple>
  /** An L1 token's ERC-20 symbol. */
  l1Symbol(token: Address): Promise<string>
  /** Runs the tracker over the records a rescan rebuilt. */
  wake(): void
  /** Rejects a pass that skipped a burn whose executor it could not read, after rebuilding the rest. */
  strict?: boolean
  readExecutor: PageChain["withdrawalExecutorAt"]
  chain: PageChain
}

/**
 * Once per session and token: rebuild the records this browser lost from an account's own
 * recovery events on every token it holds, Savings' included, and wake the tracker for them.
 * Reading the events syncs PXE first, so a fresh device gets its whole history. Tokens run one at a
 * time; a token missing from an earlier call is scanned when a later call names it. A failed pass,
 * or one that skipped a burn whose executor it could not read, is dropped so a later call tries
 * again. Resolves to the records created.
 */
export function rescanWithdrawals(deps: RescanDeps, scan = rescanToken) {
  const passes = new Map<string, Promise<WithdrawalRecord[]>>()
  return async (
    wallet: ObsidionWallet,
    /** The account whose burns are read. */
    owner: string,
    tokens: RescanToken[],
  ): Promise<WithdrawalRecord[]> => {
    const rebuilt: WithdrawalRecord[] = []
    for (const token of tokens) {
      const key = token.tuple?.l2Token ?? "main"
      let pass = passes.get(key)
      if (!pass) {
        let skipped = false
        const forget = () => {
          if (passes.get(key) === made) passes.delete(key)
        }
        const skip = () => {
          skipped = true
          forget()
        }
        const made = scan(deps, wallet, owner, token, skip).then((records) => {
          if (token.partial || (deps.strict && skipped))
            throw new WalletError(
              "scan.incomplete",
              `rescan ${token.label ?? key} ran without every executor`,
            )
          return records
        })
        passes.set(key, made)
        made.catch(forget)
        pass = made
      }
      rebuilt.push(...(await pass))
    }
    return rebuilt
  }
}

/**
 * Rebuilds the withdrawals of Main and of each token `shares` names, once per session. A fresh
 * device gets a move out's burn from its share token, which the move's finalize by hand needs. A
 * failed pass retries, scanning only the tokens that failed.
 */
export function withdrawalRescan(
  needs: {
    wallet: Service<ObsidionWallet>
    account: Service<ObsidionAccount>
    token: Service<TokenService>
  },
  rescan: ReturnType<typeof rescanWithdrawals>,
  shares: (account: ObsidionAccount) => Promise<RescanToken[]>,
): Task {
  return task("withdrawalRescan", {
    needs,
    after: { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } },
    every: "once",
    backoff: RESCAN_BACKOFF,
    async run({ wallet, account, token, signal }) {
      const owner = account.getAddress().toString()
      const tokens = [{ tokenService: token }, ...(await shares(account))]
      await within(rescan(wallet, owner, tokens), "withdrawalRescan", { signal })
    },
  })
}

async function rescanToken(
  deps: RescanDeps,
  wallet: ObsidionWallet,
  owner: string,
  {
    tokenService,
    tuple,
    label,
    readExecutor = (address) => deps.readExecutor(address, "plain").read(),
  }: RescanToken,
  forget: () => void,
): Promise<WithdrawalRecord[]> {
  const token = await tokenService.fetchTokenInformation()
  const deployment = tuple ?? (await deps.deployment())
  const wiring = resolveWithdrawalWiring(deployment)
  if (!wiring) return []
  // The L1 token the burned amounts count, not the L2 token's own symbol.
  const tokenSymbol = await deps.l1Symbol(bridgeUnderlying(deployment) as Address)
  // Reading the token's events runs its sync, which needs its immutables stored in this PXE.
  await tokenService.getTokenContract()
  const rebuilt = await rebuildWithdrawals({
    source: createWithdrawEventSource({
      wallet,
      portal: await portalDomainOfToken(deps.chain, deployment.l2Token),
      accountAddress: owner,
      // Every executor the account's burns name, not only the one the bridge lists today.
      readExecutor: (address) =>
        readExecutor(address).catch((err: unknown) => {
          forget()
          throw err
        }),
      onSighted: deps.onSighted,
    }),
    store: deps.store,
    keep: deps.keep,
    chainName: deps.chainName,
    tokenSymbol,
    tokenDecimals: token.decimals,
    networkId: wallet.networkId,
    deployment: { portal: wiring.portal, l2Token: wiring.l2Token },
    report: ({ tokenSymbol, events, unknown, created, savingsMoves }) =>
      console.info(
        `[withdrawGateway] rescan ${
          label ?? tokenSymbol
        }: ${events} withdrawals, ${unknown} unknown, ${
          created.length
        } rebuilt (${savingsMoves} Savings moves)`,
      ),
  })
  // Most rebuilt burns settled long ago; until a pass reads that, their rows show in progress.
  if (rebuilt.length > 0) deps.wake()
  return rebuilt
}

export interface WithdrawDeps {
  screener: AddressScreener
  session: Session
}

/** The front-core withdraw kit over this session and its account. */
export function withdrawKit(deps: WithdrawDeps, account: AccountKit): WithdrawKit {
  const kit = { ...deps, ...account }
  const { page } = deps.session
  return {
    screener: deps.screener,
    account: account.account,
    tokenService: account.tokenService,
    session: deps.session,
    chain: page.chain,
    l1: () => l1PublicClient(page.config),
    sponsor: () => claimSponsorContext(kit, RAIL_REGISTERED),
    sponsorMined: (sponsor) => noteSponsoredMine(kit, sponsor, "withdrawal"),
  }
}

/**
 * Run a sponsored withdrawal end to end: refuse an amount over the per-withdrawal limit, screen the
 * recipient, then {@link runBurn} through the ClaimFPC batch. The record is the source of truth
 * from there: oxide's relayer finalizes on L1 and the tracker walks the phases to `done`.
 */
export function submitSponsoredWithdrawal(
  deps: WithdrawDeps,
  recipient: Address,
  /** The burn, in DAI base units. */
  amountAtomic: bigint,
  onStage: (stage: WithdrawStage) => void,
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  swap?: SwapCommit,
  proverTip = 0n,
): Promise<WithdrawalRecord> {
  const amount = usdBalance(formatUnits(amountAtomic, DEFAULT_DECIMALS))
  const summary = `${amount} to ${recipientAlias?.trim() || "Ethereum"}`
  return runOperation(
    deps.session,
    { operationId: nextOperationId("withdraw"), flow: "withdraw", summary },
    (op) =>
      submitSponsoredWithdrawalFlow(
        op,
        deps,
        recipient,
        amountAtomic,
        onStage,
        recipientAlias,
        receiveAsset,
        swap,
        proverTip,
      ),
  )
}

/**
 * Who may recover a swap escrow the route cannot deliver, and the secret its recovery salt derives
 * from.
 */
export interface SwapRecoverer {
  account: Address
  secret: FieldLike
}

/**
 * Plan the swap leg of a burn. A non-DAI output, or any output with a gas swap, burns to oxide's
 * counterfactual SwapEscrow instead of the recipient; the sdk pairs the escrow's swap with the
 * release in the Broadcaster call riding the burn tx, so a mined burn implies a mined broadcast. Call it before the record exists, so a
 * bad manifest aborts with nothing persisted and the escrow args land on the record before the
 * burn is sent.
 * Undefined for DAI without a gas swap.
 */
export async function planSwapLeg(
  reads: Pick<PageChain, "oxideTuple" | "withdrawalExecutorAt">,
  /** Who can take the escrow back on the deployment the leg uses. */
  recoverer: (tuple: OxideEnvTuple) => Promise<SwapRecoverer>,
  receiveAsset: WithdrawalReceiveAsset,
  recipient: Address,
  amount: bigint,
  commit?: SwapCommit,
  source?: OxideEnvTuple,
  /** Must match the burn's, which the escrow's funding is net of. */
  proverTip = 0n,
  /** DAI the escrow swaps to ETH for the recipient: with it, even DAI rides an escrow. */
  daiForGas = 0n,
): Promise<SwapOnWithdrawLeg | undefined> {
  if (receiveAsset === "DAI" && daiForGas === 0n) return undefined
  if (!commit) throw new Error("Swap fee unavailable. Withdraw DAI instead.")
  const tuple = source ?? (await reads.oxideTuple.read())
  requireTupleField(tuple, "l2Broadcaster")
  const swapEscrowFactoryV2 = requireTupleField(tuple, "swapEscrowFactoryV2") as Address
  const nonce = Fr.random().toString() as Hex
  const [{ account, secret }, withdrawalFee] = await Promise.all([
    recoverer(tuple),
    withdrawalExecutorFee(reads, tuple),
  ])
  const plan = planSwapOnWithdraw({
    swapEscrowFactoryV2,
    output: receiveAsset,
    l1Recipient: recipient,
    amount,
    withdrawalFee,
    withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    proverTip,
    relayerTip: commit.relayerTip,
    daiForGas,
    recovery: { account, salt: deriveSwapEscrowRecoverySalt(secret, nonce) },
    nonce,
  })

  return {
    output: receiveAsset,
    source: { portal: tuple.portal, l2Token: tuple.l2Token },
    plan,
    factory: swapEscrowFactoryV2,
  }
}

async function submitSponsoredWithdrawalFlow(
  op: OperationHandle,
  deps: WithdrawDeps,
  recipient: Address,
  amount: bigint,
  onStage: (stage: WithdrawStage) => void,
  /** User label for the recipient; shown by the sheet and the activity row. */
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  /**
   * The simulation the user confirmed: the escrow commits to its tip, and the record keeps its estimate
   * for the detail sheet. Required for a swap route — without a simulated tip there is nothing to offer
   * the relayer.
   */
  swapCommit?: SwapCommit,
  /** Paid to the first prover of the burn's checkpoint, out of the burn. */
  proverTip = 0n,
): Promise<WithdrawalRecord> {
  onStage("building")
  const kit = withdrawKit(deps, await accountKitOf(deps.session))
  assertWithinWithdrawalLimit(amount, await deps.session.page.chain.currentTxAmountCap.read())
  const ctx = await burnContext(kit, recipient)
  const swap = await planSwapLeg(
    deps.session.page.chain,
    (tuple) => sessionSwapRecoverer(deps.session, tuple),
    receiveAsset,
    recipient,
    amount,
    swapCommit,
    ctx.tuple,
    proverTip,
  )
  const burn = { recipient, recipientAlias, amount, swap, swapCommit, proverTip }
  return (await runSponsoredBurn(op, kit, ctx, burn, onStage)).record
}

/** A sponsored burn mined: the subscription and the FPC's fuel are noted; nothing after the mine fails the burn. */
export function noteSponsoredMine(
  deps: Parameters<typeof noteSubscribed>[0] &
    Pick<AccountKit, "wallet" | "contractService"> & { session: Pick<Session, "oweFpcRefuel"> },
  sponsor: ClaimSponsorContext,
  what: string,
): void {
  try {
    if (sponsor.subscribe) noteSubscribed(deps, sponsor.fpcAddress, sponsor.railId)
    deps.session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
  } catch (err) {
    console.warn(`[withdrawGateway] ${what} mined; sponsor bookkeeping failed:`, err)
  }
}

/** This wallet's Oxide account and its secret: the one handed in, else the unlocked passkey secret. */
export async function sessionSwapRecoverer(
  session: Pick<Session, "auth" | "page">,
  tuple: OxideEnvTuple,
  secret?: Fr,
): Promise<SwapRecoverer> {
  const msk = secret ?? (await session.auth.getSecretKey())
  if (!msk) throw new Error("Unlock your wallet with your passkey and try again.")
  const account = await predictAccountAddress(
    l1PublicClient(session.page.config),
    requireTupleField(tuple, "accountFactory") as Address,
    deriveBootstrapKey(msk).address,
  )
  return { account, secret: msk }
}
