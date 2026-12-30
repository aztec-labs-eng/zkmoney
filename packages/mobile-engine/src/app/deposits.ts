// The account's own deposit addresses, as the app's Add funds screens read them.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { sipaFactoryFor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { WalletError } from "@obsidion/core/errors"
import {
  depositAmounts,
  depositArrivalMinutes,
  depositArrivalSeconds,
  derived,
  isUnfundedSipaDeposit,
  loadArrivalGrid,
  loadDepositDisplayFacts,
  loadDepositTokens,
  loadRecords,
  settlementOf,
  within,
  type ReadonlyStore,
  type Session,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import { usdFigure } from "@obsidion/wallet-features/format"
import { MINIMUM_DEPOSIT } from "@obsidion/wallet-features/deposit/minimumDeposit"
import {
  openRegistration,
  registrationDepositOwed,
} from "@obsidion/wallet-features/flows/registration/openRegistration"
import { registrationDepositTarget } from "@obsidion/wallet-features/flows/registration/registrationDepositTarget"
import type { DepositTarget } from "@obsidion/wallet-features/sipa/depositTarget"
import { until } from "@obsidion/wallet-features/operations/operations"
import {
  SIPA_POOL_MAX_AGE_MS,
  sipaPoolRouteTokens,
} from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { formatPublicLimit } from "@obsidion/wallet-features/limits/publicLimitWords"
import { tokenName } from "@obsidion/wallet-features/token/tokenName"
import { formatUnits, getAddress, type Address } from "viem"
import { announced } from "./announcedAddress"
import type { Lifecycle } from "./lifecycle"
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

const landed = (record: SipaDeposit) => record.broadcast?.state === "landed"

/**
 * The address `account` was last handed that no funds reached, while it is young enough for the
 * relayer to watch and it sweeps `token` on the pinned deployment. Its age counts from its
 * broadcast, as the relayer's does. One whose broadcast landed comes first, as it can show at once.
 * It is handed out again, landed or not: each new address owes a proof, and the account may hold only
 * a few unpublished.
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
        now - r.broadcast.createdAt < SIPA_POOL_MAX_AGE_MS &&
        r.recipientL2Address.toLowerCase() === lower &&
        isUnfundedSipaDeposit(r) &&
        onPinnedRoute(r, tuple, token),
    )
    .sort((a, b) => Number(landed(b)) - Number(landed(a)) || b.startTime - a.startTime)[0]
    ?.sipaAddress
}

/**
 * `shownUnfunded`'s address for `token`, among those whose broadcast named every token the pinned
 * route sweeps, marked shown again. The relayer sweeps only the tokens a broadcast named: any other,
 * such as ETH sent to one broadcast before the table took it, waits at the address until this wallet
 * broadcasts it again. A broadcast not sent yet names the table's as it goes.
 */
export async function handOutAgain(
  { page, sipaDeposits }: Pick<Session, "page" | "sipaDeposits">,
  account: string,
  tuple: OxideEnvTuple,
  token: string,
): Promise<string | undefined> {
  const routeTokens = await sipaPoolRouteTokens(page, tuple)
  const records = await loadRecords(sipaDeposits.view)
  const swept = records.filter(
    ({ broadcast }) =>
      (broadcast?.state !== "landed" && broadcast?.state !== "sent") ||
      routeTokens.every((t) => broadcast.tokens?.includes(t as Address)),
  )
  const now = page.now()
  const shown = shownUnfunded(swept, account, now, tuple, token)
  if (shown) await sipaDeposits.apply(shown, { type: "shown", at: now })
  return shown
}

/** Reads the chain's slots, and answers the whole minutes until a deposit sent now is in the wallet. */
export async function arrivalMinutes({
  wallet,
  page,
}: Pick<Session, "wallet" | "page">): Promise<() => number> {
  const grid = await wallet.ready().then(({ node }) => loadArrivalGrid(node))
  return () =>
    depositArrivalMinutes(depositArrivalSeconds({ nowSeconds: page.now() / 1000, ...grid }))
}

export interface AccountDeposits {
  tokens(): Promise<DepositToken[]>
  address(token: string): Promise<DepositOffer>
  list: ReadonlyStore<RecordsView<EngineDeposit>>
}

export function openDeposits(
  session: Session,
  tag: string,
  account: string,
  backgroundWork: Lifecycle["backgroundWork"],
): AccountDeposits {
  const { page, sipaAddresses, sipaPipeline } = session
  if (!sipaAddresses || !sipaPipeline)
    throw new WalletError("invariant", "the Session hands out no deposit address")
  /** A derivation in flight, which a second ask joins rather than deriving its own. */
  let deriving: Promise<string> | undefined
  /** An address nobody was shown, whose broadcast may still be owed: `announced` waits for it. */
  const derive = () =>
    (deriving ??= sipaAddresses
      .depositAddress(tag)
      .then(({ address }) => address)
      .finally(() => (deriving = undefined)))
  const registrationTarget = registrationDepositTarget(session)
  /** The registration's target while it takes the deposit at `address`. */
  const targetAt = (address: string, target: DepositTarget | undefined) =>
    same(target?.address.address, address) ? target : undefined
  /** The registration's address, once announced. */
  const registrationAddress = async () => {
    const record = () => openRegistration(session)?.record
    const address = record()?.sipaAddress
    if (!address) throw new WalletError("invariant", "no registration owes its deposit")
    const unowed = () => {
      const known = record()
      // The registration moved to another address, or is over.
      if (!known || !same(known.sipaAddress, address))
        return new WalletError("deposit.addressUnpublished")
      // One an earlier page sent outside the ledger owes nothing more. One whose predecessor spent
      // the registration's one broadcast is never announced.
      if (known.broadcast) return null
      return known.replaced?.broadcastSpent
        ? new WalletError("deposit.addressUnpublished")
        : undefined
    }
    // A sign-up left for two days has no target until its broadcast is recorded, which the
    // broadcasts task does last.
    await announced(session, address, backgroundWork, unowed, () =>
      Boolean(targetAt(address, registrationTarget.get())),
    )
    return address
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
      const tokens = await loadDepositTokens(page)
      const picked = tokens.offered.find((t) => t.address.toLowerCase() === token.toLowerCase())
      if (!picked) throw new WalletError("invariant", `no deposit takes ${token}`)
      const row = settlementOf(tokens, picked)
      // Reads first: a failed read leaves no derived address unseen.
      const [facts, minutes, tuple] = await Promise.all([
        loadDepositDisplayFacts(page, picked),
        arrivalMinutes(session),
        page.chain.oxideTuple.read(),
      ])
      // The published limit, as the web shows it. The portal's cap sits above it to leave room for
      // a swap or fees.
      const max = formatPublicLimit()
      // A registration still owed its deposit takes it at its own address, whose sweep registers
      // the tag: its fee is the registration's, and its least is the registration's ask.
      if (registrationDepositOwed(session)) {
        const address = await registrationAddress()
        const target = await within(
          // The registration may move to another address, which is announced on its own.
          until(registrationTarget, (known) => targetAt(address, known)),
          "registration deposit address",
          { ms: TARGET_MS },
        )
        const least = target.ask ?? target.floor
        return {
          address: getAddress(address),
          fee: usdFigure(formatUnits(target.fee ?? 0n, row.decimals)),
          min: least === undefined ? MINIMUM_DEPOSIT : usdFigure(formatUnits(least, row.decimals)),
          max,
          minutes: minutes(),
        }
      }
      const shown = await handOutAgain(session, account, tuple, picked.address)
      const address = shown ?? (await derive())
      await announced(session, address, backgroundWork)
      return {
        address: getAddress(address),
        fee: usdFigure(facts.fee),
        min: MINIMUM_DEPOSIT,
        max,
        minutes: minutes(),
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
