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
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, Hex } from "viem"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  nextOperationId,
  planSwapOnWithdraw,
  predictAccountAddress,
  type ClaimSponsorContext,
} from "@obsidion/sdk"
import {
  burnContext,
  deriveBootstrapKey,
  deriveSwapEscrowRecoverySalt,
  runSponsoredBurn,
  withdrawalExecutorFee,
  runOperation,
  type OperationHandle,
  RAIL_REGISTERED,
} from "@obsidion/front-core"
import type {
  SwapCommit,
  SwapOnWithdrawLeg,
  WithdrawKit,
  WithdrawStage,
  AddressScreener,
  FieldLike,
  WithdrawalRecord,
} from "@obsidion/front-core"
import { requireTupleField } from "@obsidion/front-core"
import { l1PublicClient } from "../../config/oxideTuple"
import { usdBalance } from "../../ui/format"
import { accountKitOf, type AccountKit, type Session } from "../../session/session"
import { claimSponsorContext, noteSubscribed } from "../registration/claimSponsorship"
import { assertWithinWithdrawalLimit } from "../limits/withdrawalLimit"
import type { WithdrawalReceiveAsset } from "./withdrawAssets"
import type { PageChain } from "../../session/pageChain"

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
