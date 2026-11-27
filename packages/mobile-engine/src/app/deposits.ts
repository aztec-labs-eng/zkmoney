// The account's own deposit addresses, as the app's Add funds screens read them.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { WalletError } from "@obsidion/core/errors"
import {
  depositAmounts,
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
  settlementOf,
  type ReadonlyStore,
  type Session,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import exitCopy from "@obsidion/wallet-features/deposit/DepositExitModal/DepositExitModal.copy"
import { unsweepableCopy } from "@obsidion/wallet-features/deposit/unsweepableCopy"
import { usdFigure } from "@obsidion/wallet-features/format"
import { recoverDeposit } from "@obsidion/wallet-features/flows/deposit/sipaRecovery"
import { MINIMUM_DEPOSIT } from "@obsidion/wallet-features/deposit/minimumDeposit"
import { SIPA_POOL_MAX_AGE_MS } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { usdFigureGrouped } from "@obsidion/wallet-features/limits/publicLimitWords"
import { tokenName } from "@obsidion/wallet-features/token/tokenName"
import { formatUnits, getAddress, type Hex } from "viem"
import type {
  DepositExit,
  DepositOffer,
  DepositStage,
  DepositToken,
  EngineDeposit,
  RecordsView,
} from "../protocol"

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

/** Where a deposit to the address stands. Funds seen on L1 before any sweep are arriving. */
export function depositStage(record: SipaDeposit, exit?: DepositExit): DepositStage {
  if (record.phase === "claimed") return "added"
  if (record.phase === "recovered") return "recovered"
  if (record.recoveryTxHash) return "recovering"
  if (exit || STUCK.includes(record.phase)) return "stuck"
  return ARRIVING.includes(record.phase) || depositAmounts(record).grossAtomic > 0n
    ? "arriving"
    : "waiting"
}

export function engineDeposit(record: SipaDeposit, now: number): EngineDeposit {
  const amounts = depositAmounts(record, recordDecimals(record))
  const exit = depositExit(record, now)
  return {
    address: record.sipaAddress.toLowerCase(),
    stage: depositStage(record, exit),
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
 * pinned table are its terms. A legacy address sweeps the one token it was derived for.
 */
export function onPinnedRoute(record: SipaDeposit, tuple: OxideEnvTuple, token: string): boolean {
  const { origin } = record
  if (!origin || origin.rollupVersion !== tuple.rollupVersion) return false
  if (!same(origin.sipaFactory, tuple.sipaFactory)) return false
  return origin.protocol === "account"
    ? same(origin.forwardingTable, tuple.forwardingTable)
    : same(record.tokenAddress, token)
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

/** A plain deposit's recovery refunds no registration. */
const NO_REGISTRATION = { confirmed: async () => {} }

export interface AccountDeposits {
  tokens(): Promise<DepositToken[]>
  address(token: string): Promise<DepositOffer>
  /** Sends the deposit at `address` out to the connected wallet `from`. */
  recover(address: string, from: string): Promise<{ hash: string }>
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
      const tokens = await loadDepositTokens(page)
      const picked = tokens.offered.find((t) => t.address.toLowerCase() === token.toLowerCase())
      if (!picked) throw new WalletError("invariant", `no deposit takes ${token}`)
      const row = settlementOf(tokens, picked)
      // Reads first: a failed read leaves no derived address unseen.
      const [facts, grid, tuple] = await Promise.all([
        loadDepositDisplayFacts(page, picked),
        session.wallet.ready().then((wallet) => loadArrivalGrid(wallet.node)),
        page.chain.oxideTuple.read(),
      ])
      const now = page.now()
      const records = await loadRecords(session.sipaDeposits.view)
      const shown = shownUnfunded(records, account, now, tuple, picked.address)
      if (shown) await session.sipaDeposits.apply(shown, { type: "shown", at: now })
      const address = shown ?? (await derive())
      const seconds = depositArrivalSeconds({ nowSeconds: now / 1000, ...grid })
      return {
        address: getAddress(address),
        fee: usdFigure(facts.fee),
        min: MINIMUM_DEPOSIT,
        max: usdFigureGrouped(formatUnits(facts.txAmountCap, row.decimals)),
        minutes: depositArrivalMinutes(seconds),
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
    // Subscribed through the pipeline's `observedAt`, so the check reads L1 while the app watches;
    // the wall clock moves a sweep past its stuck time.
    list: derived(
      [session.sipaDeposits.view, sipaPipeline.observedAt, page.wallClock] as const,
      ({ records, loaded, failed }, _, now) => ({
        records: records.filter((r) => r.slot).map((r) => engineDeposit(r, now)),
        loaded,
        failed,
      }),
    ),
  }
}
