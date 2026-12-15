// The account's own deposit addresses, as the app's Add funds screens read them.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { sipaFactoryFor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { WalletError } from "@obsidion/core/errors"
import {
  activeCapacityKey,
  admitDeposit,
  depositAmounts,
  depositCapacityStore,
  depositValuation,
  depositArrivalMinutes,
  depositArrivalSeconds,
  depositExitOffer,
  derived,
  isNativeEth,
  isUnfundedSipaDeposit,
  loadArrivalGrid,
  loadDepositDisplayFacts,
  loadDepositTokens,
  loadRecords,
  memoryStore,
  readL1DepositTokenBalance,
  settlementOf,
  within,
  type DepositDisplayFacts,
  type DepositTokenOption,
  type DepositTokens,
  type ReadonlyStore,
  type Session,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import exitCopy from "@obsidion/wallet-features/deposit/DepositExitModal/DepositExitModal.copy"
import { unsweepableCopy } from "@obsidion/wallet-features/deposit/unsweepableCopy"
import { usdFigure } from "@obsidion/wallet-features/format"
import { recoverDeposit } from "@obsidion/wallet-features/flows/deposit/sipaRecovery"
import {
  runFundingPreflight,
  UNKNOWN_CAPACITY,
} from "@obsidion/wallet-features/flows/deposit/fundingPreflight"
import { MINIMUM_DEPOSIT } from "@obsidion/wallet-features/deposit/minimumDeposit"
import { registrationDepositOwed } from "@obsidion/wallet-features/flows/registration/openRegistration"
import { registrationDepositTarget } from "@obsidion/wallet-features/flows/registration/registrationDepositTarget"
import { until } from "@obsidion/wallet-features/operations/operations"
import { SIPA_POOL_MAX_AGE_MS } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { formatPublicLimit } from "@obsidion/wallet-features/limits/publicLimitWords"
import { tokenName } from "@obsidion/wallet-features/token/tokenName"
import { formatUnits, getAddress, parseUnits, type Address, type Hex } from "viem"
import type {
  DepositExit,
  DepositOffer,
  DepositStage,
  DepositToken,
  EngineDeposit,
  WalletFunded,
  WalletFunding,
  RecordsView,
} from "../protocol"

/** How long the registration's address may take to be known once the registration is owed. */
const TARGET_MS = 30_000

const ARRIVING: readonly SipaDeposit["phase"][] = ["funding", "funded", "sweeping", "pendingClaim"]
const STUCK: readonly SipaDeposit["phase"][] = ["failed", "recoverable"]

/** A record that swaps into its row token holds that token's amounts; a past payment its own. */
export const recordDecimals = (record: SipaDeposit) =>
  record.rowToken ? DEFAULT_DECIMALS : record.tokenDecimals ?? DEFAULT_DECIMALS

/** The recovery a deposit offers at `now`. A sweep the page can't send offers none. */
export function depositExit(record: SipaDeposit, now: number): DepositExit | undefined {
  // The page recovers plain deposits alone, and tracks no processing.
  if (record.intent) return undefined
  const reason = depositExitOffer(record, { now })?.reason
  if (reason === "unsweepable")
    return {
      reason,
      why: unsweepableCopy(record, {
        amounts: depositAmounts(record, recordDecimals(record)),
        nativeEth: isNativeEth(record.tokenAddress),
      }),
    }
  if (reason === "stuck") return { reason, why: exitCopy.stuck }
  return undefined
}

/**
 * Where a deposit to the address stands. Funds seen on L1 before any sweep are arriving, and so is
 * a send from the connected wallet once it has a hash.
 */
export function depositStage(
  record: SipaDeposit,
  exit?: DepositExit,
  sending?: boolean,
): DepositStage {
  if (record.phase === "claimed") return "added"
  if (record.phase === "recovered") return "recovered"
  if (record.recoveryTxHash) return "recovering"
  if (exit || STUCK.includes(record.phase)) return "stuck"
  return ARRIVING.includes(record.phase) ||
    sending ||
    record.fundingTxHash ||
    depositAmounts(record).grossAtomic > 0n
    ? "arriving"
    : "waiting"
}

export function engineDeposit(record: SipaDeposit, now: number, sending?: boolean): EngineDeposit {
  const amounts = depositAmounts(record, recordDecimals(record))
  const exit = depositExit(record, now)
  return {
    address: record.sipaAddress.toLowerCase(),
    stage: depositStage(record, exit, sending),
    ...(exit && { exit }),
    ...(amounts.grossAtomic > 0n && { sent: usdFigure(amounts.grossDisplay) }),
    ...(amounts.feeKnown && {
      fee: usdFigure(amounts.feeDisplay),
      credited: usdFigure(amounts.netDisplay),
    }),
  }
}

const same = (a: string | undefined, b: string | undefined) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase()

/**
 * Whether `record`'s address sweeps `token` through `tuple`'s deployment, so the terms read off the
 * pinned table are its terms. Its factory must be the one that deploys the deployment's deposit
 * addresses. A per-type factory's address commits to no rollup version, and a legacy address sweeps
 * the one token it was derived for.
 */
export function onPinnedRoute(record: SipaDeposit, tuple: OxideEnvTuple, token: string): boolean {
  const { origin } = record
  if (!origin || !same(origin.sipaFactory, sipaFactoryFor(tuple, "deposit"))) return false
  if (origin.protocol !== "factory" && origin.rollupVersion !== tuple.rollupVersion) return false
  return origin.protocol === "legacy-eoa"
    ? same(record.tokenAddress, token)
    : same(origin.forwardingTable, tuple.forwardingTable)
}

/**
 * The address `account` was last shown that no funds reached, while the relayer still watches it
 * and it sweeps `token` on the pinned deployment. It is shown again: each new address owes a proof,
 * and the account may hold only a few unpublished.
 */
export function shownUnfunded(
  records: readonly SipaDeposit[],
  account: string,
  now: number,
  tuple: OxideEnvTuple,
  token: string,
): string | undefined {
  const lower = account.toLowerCase()
  return records
    .filter(
      (r) =>
        r.broadcast?.kind === "deposit" &&
        r.broadcast.shownAt !== undefined &&
        now - r.broadcast.shownAt < SIPA_POOL_MAX_AGE_MS &&
        r.recipientL2Address.toLowerCase() === lower &&
        isUnfundedSipaDeposit(r) &&
        onPinnedRoute(r, tuple, token),
    )
    .reduce<SipaDeposit | undefined>((a, r) => (a && a.startTime >= r.startTime ? a : r), undefined)
    ?.sipaAddress
}

/** Whether the portal takes `sentAtomic` of `token` sent to a deposit address, fee included. */
export function admitSend(
  token: DepositTokenOption,
  tokens: Pick<DepositTokens, "offered">,
  facts: Pick<DepositDisplayFacts, "fee" | "txAmountCap">,
  sentAtomic: bigint,
) {
  const one = parseUnits("1", token.decimals)
  return admitDeposit(
    {
      token,
      depositFeeAtomic: parseUnits(facts.fee, token.decimals),
      txAmountCap: facts.txAmountCap,
      minimumAtomic: one,
    },
    {
      landedAtomic: sentAtomic,
      gross: {
        atomic: sentAtomic,
        decimals: token.decimals,
        valuation: depositValuation(token, tokens),
      },
    },
  )
}

/** What a wallet may send of `token`, fee included: the least lands one whole coin. */
export function sendLimits(
  token: DepositTokenOption,
  tokens: Pick<DepositTokens, "offered">,
  facts: Pick<DepositDisplayFacts, "fee" | "txAmountCap">,
): NonNullable<DepositOffer["send"]> {
  const least = parseUnits(facts.fee, token.decimals) + parseUnits("1", token.decimals)
  const most = admitSend(token, tokens, facts, 0n).maxLandedAtomic
  return {
    fee: facts.fee,
    min: formatUnits(least, token.decimals),
    ...(most !== undefined && { max: formatUnits(most, token.decimals) }),
  }
}

/** A plain deposit's recovery refunds no registration. */
const NO_REGISTRATION = { confirmed: async () => {} }

export interface AccountDeposits {
  tokens(): Promise<DepositToken[]>
  address(token: string): Promise<DepositOffer>
  /** Sends the deposit at `address` out to the connected wallet `from`. */
  recover(address: string, from: string): Promise<{ hash: string }>
  /** What the connected wallet `account` holds of `token`. */
  walletBalance(token: string, account: string): Promise<{ amount: string }>
  /**
   * Sends from the connected wallet to the shown deposit address. The address lists as arriving
   * from the hash; this settles once Ethereum confirms the send. A wallet short of the amount sends
   * nothing, and this answers what it holds.
   */
  fund(funding: WalletFunding): Promise<WalletFunded>
  list: ReadonlyStore<RecordsView<EngineDeposit>>
}

export function openDeposits(session: Session, tag: string, account: string): AccountDeposits {
  const { page, sipaAddresses, sipaPipeline } = session
  if (!sipaAddresses || !sipaPipeline)
    throw new WalletError("invariant", "the Session hands out no deposit address")
  /** A derivation in flight, which a second ask joins rather than deriving its own. */
  let deriving: Promise<string> | undefined
  const derive = () =>
    (deriving ??= sipaAddresses
      .depositAddress(tag)
      .then(({ address }) => address)
      .finally(() => (deriving = undefined)))
  // Where a wallet send is on its way: the record is stamped only once Ethereum confirms it.
  const sending = memoryStore<ReadonlySet<string>>(new Set())
  const offered = async (token: string) => {
    const tokens = await loadDepositTokens(page)
    const picked = tokens.offered.find((t) => t.address.toLowerCase() === token.toLowerCase())
    if (!picked) throw new WalletError("invariant", `no deposit takes ${token}`)
    return { tokens, picked }
  }
  return {
    async tokens() {
      const { offered } = await loadDepositTokens(page)
      return offered.map(({ address, symbol, decimals }) => ({
        address,
        symbol,
        name: tokenName(symbol),
        decimals,
      }))
    },
    async address(token) {
      const { tokens, picked } = await offered(token)
      const row = settlementOf(tokens, picked)
      // Reads first: a failed read leaves no derived address unseen.
      const [facts, grid, tuple] = await Promise.all([
        loadDepositDisplayFacts(page, picked),
        session.wallet.ready().then((wallet) => loadArrivalGrid(wallet.node)),
        page.chain.oxideTuple.read(),
      ])
      const now = page.now()
      const seconds = depositArrivalSeconds({ nowSeconds: now / 1000, ...grid })
      // The published limit, as the web shows it. The portal's cap sits above it to leave room for
      // a swap or fees.
      const max = formatPublicLimit()
      // A registration still owed its deposit takes it at its own address, whose sweep registers
      // the tag: its fee is the registration's, and its least is the registration's ask.
      if (registrationDepositOwed(session)) {
        const target = await within(
          until(registrationDepositTarget(session), (known) => known),
          "registration deposit address",
          { ms: TARGET_MS },
        )
        const least = target.ask ?? target.floor
        return {
          address: getAddress(target.address.address),
          fee: usdFigure(formatUnits(target.fee ?? 0n, row.decimals)),
          min: least === undefined ? MINIMUM_DEPOSIT : usdFigure(formatUnits(least, row.decimals)),
          max,
          minutes: depositArrivalMinutes(seconds),
        }
      }
      const records = await loadRecords(session.sipaDeposits.view)
      const shown = shownUnfunded(records, account, now, tuple, picked.address)
      if (shown) await session.sipaDeposits.apply(shown, { type: "shown", at: now })
      const address = shown ?? (await derive())
      return {
        address: getAddress(address),
        fee: usdFigure(facts.fee),
        min: MINIMUM_DEPOSIT,
        max,
        minutes: depositArrivalMinutes(seconds),
        send: sendLimits(picked, tokens, facts),
      }
    },
    async recover(address, from) {
      const lower = address.toLowerCase()
      const record = (await loadRecords(session.sipaDeposits.view)).find(
        (r) => !r.intent && r.sipaAddress.toLowerCase() === lower,
      )
      if (!record) throw new WalletError("invariant", `no deposit at ${address}`)
      const hash = await recoverDeposit(record, {
        session: { ...session, registrationRecovery: NO_REGISTRATION },
        from: from as Hex,
      })
      return { hash }
    },
    async walletBalance(token, account) {
      const { raw } = await readL1DepositTokenBalance(account as Address, token as Address, page)
      const { picked } = await offered(token)
      return { amount: formatUnits(raw, picked.decimals) }
    },
    async fund({ address, token, amount, fee, from, walletName }) {
      const { tokens, picked } = await offered(token)
      const facts = await loadDepositDisplayFacts(page, picked)
      const admission = admitSend(picked, tokens, facts, parseUnits(amount, picked.decimals))
      // The form keeps the amount within the limits the offer named.
      if (admission.problem) throw new WalletError("invariant", `deposit ${admission.problem}`)
      const capacity = depositCapacityStore(page, await activeCapacityKey(page, picked.settlesIn))
      const lower = address.toLowerCase()
      const done = () => sending.update((s) => new Set([...s].filter((a) => a !== lower)))
      const funded = await session
        .fundDeposit({
          target: { address: getAddress(address), name: tag },
          onSubmitted: () => sending.update((s) => new Set(s).add(lower)),
          amountDisplay: amount,
          from: from as Hex,
          walletName,
          tokenSymbol: picked.symbol,
          token: picked,
          preflight: (fresh) =>
            runFundingPreflight({
              store: capacity,
              required: admission.required,
              unknownCapacity: UNKNOWN_CAPACITY,
              shownFee: fee,
              freshFee: fresh.feeDisplay,
              now: page.now,
            }),
        })
        .finally(done)
      return "shortfall" in funded
        ? { shortfall: formatUnits(funded.shortfall.raw, funded.shortfall.decimals) }
        : { hash: funded.txHash }
    },
    // Subscribed through the pipeline's `observedAt`, so the check reads L1 while the app watches;
    // the wall clock moves a sweep past its stuck time.
    list: derived(
      [session.sipaDeposits.view, sipaPipeline.observedAt, page.wallClock, sending] as const,
      ({ records, loaded, failed }, _, now, sent) => ({
        // The account's own addresses, and its registration's.
        records: records
          .filter((r) => r.slot || r.intent === "registration")
          .map((r) => engineDeposit(r, now, sent.has(r.sipaAddress.toLowerCase()))),
        loaded,
        failed,
      }),
    ),
  }
}
