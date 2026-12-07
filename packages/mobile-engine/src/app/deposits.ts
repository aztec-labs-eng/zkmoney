// The account's own deposit addresses, as the app's Add funds screens read them.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { sipaFactoryFor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { WalletError } from "@obsidion/core/errors"
import {
  depositAmounts,
  depositArrivalMinutes,
  depositArrivalSeconds,
  depositValuation,
  derived,
  isUnfundedSipaDeposit,
  loadArrivalGrid,
  loadDepositDisplayFacts,
  loadDepositTokens,
  loadRecords,
  maximumSendAtomic,
  settlementOf,
  within,
  type DepositTokenOption,
  type DepositTokens,
  type ReadonlyStore,
  type Session,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import { usdFigure } from "@obsidion/wallet-features/format"
import { MINIMUM_DEPOSIT } from "@obsidion/wallet-features/deposit/minimumDeposit"
import { registrationDepositOwed } from "@obsidion/wallet-features/flows/registration/openRegistration"
import { registrationDepositTarget } from "@obsidion/wallet-features/flows/registration/registrationDepositTarget"
import { until } from "@obsidion/wallet-features/operations/operations"
import { SIPA_POOL_MAX_AGE_MS } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import {
  formatPublicLimit,
  usdFigureGrouped,
} from "@obsidion/wallet-features/limits/publicLimitWords"
import { tokenName } from "@obsidion/wallet-features/token/tokenName"
import { formatUnits, getAddress } from "viem"
import type {
  DepositOffer,
  DepositStage,
  DepositToken,
  EngineDeposit,
  RecordsView,
} from "../protocol"

/** How long the registration's address may take to be known once the registration is owed. */
const TARGET_MS = 30_000

const ARRIVING: readonly SipaDeposit["phase"][] = ["funding", "funded", "sweeping", "pendingClaim"]
const STUCK: readonly SipaDeposit["phase"][] = ["failed", "recoverable", "recovered"]

/** A record that swaps into its row token holds that token's amounts; a past payment its own. */
export const recordDecimals = (record: SipaDeposit) =>
  record.rowToken ? DEFAULT_DECIMALS : record.tokenDecimals ?? DEFAULT_DECIMALS

/** Where a deposit to the address stands. Funds seen on L1 before any sweep are arriving. */
export function depositStage(record: SipaDeposit): DepositStage {
  if (record.phase === "claimed") return "added"
  if (STUCK.includes(record.phase)) return "stuck"
  return ARRIVING.includes(record.phase) || depositAmounts(record).grossAtomic > 0n
    ? "arriving"
    : "waiting"
}

export function engineDeposit(record: SipaDeposit): EngineDeposit {
  const amounts = depositAmounts(record, recordDecimals(record))
  return {
    address: record.sipaAddress.toLowerCase(),
    stage: depositStage(record),
    ...(amounts.grossAtomic > 0n && { sent: usdFigure(amounts.grossDisplay) }),
    ...(amounts.feeKnown && {
      fee: usdFigure(amounts.feeDisplay),
      credited: usdFigure(amounts.netDisplay),
    }),
  }
}

/**
 * The most one deposit of `picked` may send, as the web's deposit screen counts it: the published
 * limit, or the portal's cap plus the fee where that is lower. The cap sits above the limit on
 * purpose, to leave room for a swap or fees.
 */
export function depositMax(
  picked: DepositTokenOption,
  tokens: Pick<DepositTokens, "offered">,
  txAmountCap: bigint,
  feeAtomic: bigint | undefined,
): string {
  const most = maximumSendAtomic(
    { kind: "deposit", decimals: picked.decimals, swap: picked.swapped, feeAtomic, txAmountCap },
    depositValuation(picked, tokens),
  )
  return most === undefined
    ? formatPublicLimit()
    : usdFigureGrouped(formatUnits(most, picked.decimals))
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

export interface AccountDeposits {
  tokens(): Promise<DepositToken[]>
  address(token: string): Promise<DepositOffer>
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
      const seconds = depositArrivalSeconds({ nowSeconds: now / 1000, ...grid })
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
          max: depositMax(picked, tokens, facts.txAmountCap, target.fee),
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
        max: depositMax(picked, tokens, facts.txAmountCap, facts.sweepFeeAtomic),
        minutes: depositArrivalMinutes(seconds),
      }
    },
    // Subscribed through the pipeline's `observedAt`, so the check reads L1 while the app watches.
    list: derived(
      [session.sipaDeposits.view, sipaPipeline.observedAt] as const,
      ({ records, loaded, failed }) => ({
        // The account's own addresses, and its registration's.
        records: records.filter((r) => r.slot || r.intent === "registration").map(engineDeposit),
        loaded,
        failed,
      }),
    ),
  }
}
