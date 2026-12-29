// An Invest deposit sheet's address and what it takes in, as the web's Invest deposit sheet runs it.
import { WalletError } from "@obsidion/core/errors"
import {
  derived,
  loadDepositDisplayFacts,
  loadRecords,
  memoryStore,
  selectSipaDeposit,
  sipaSweepsReceived,
  type DepositDisplayFacts,
  type DepositTokens,
  type QueryEntry,
  type ReadonlyStore,
  type Session,
  type SipaDeposit,
  type SpotAsset,
} from "@obsidion/front-core/headless"
import type { AssetWords } from "@obsidion/config-client"
import {
  investDepositCoin,
  selectInvestDepositFunds,
  selectInvestDepositLimits,
  selectInvestDepositOutcome,
  type InvestDepositLimits,
} from "@obsidion/wallet-features/flows/deposit/investDeposit"
import { openInvestDepositFlow } from "@obsidion/wallet-features/flows/deposit/investDepositFlow"
import { sipaPoolRouteTokens } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { registrationDepositOwed } from "@obsidion/wallet-features/flows/registration/openRegistration"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import { assetFigure } from "@obsidion/wallet-features/format"
import type { DepositAddress } from "@obsidion/wallet-features/sipa/depositTarget"
import { getAddress, type Address } from "viem"
import type { InvestDepositOffer, InvestDepositView } from "../protocol/invest"
import { announced } from "./announcedAddress"
import { arrivalMinutes, shownUnfunded } from "./deposits"

/** The limits read once per sheet. Capacity is not read: the sheet shows the most one deposit sends. */
const UNCHECKED = { kind: "checking" } as const

/**
 * The web's flow derives nothing while the account's @tag shows as pending. The page hands it an
 * announced address, so it always reads the @tag as registered and watches that address.
 */
const REGISTERED = memoryStore({ records: [], loaded: true, failed: false }).readonly

/** What the sheet's flow holds, as the web's sheet reads it. */
export interface InvestDepositFacts {
  id: string
  asset: Pick<SpotAsset, "held" | "decimals">
  symbol: string
  coins: readonly string[]
  facts: Pick<DepositDisplayFacts, "sweepFeeAtomic" | "txAmountCap">
}

/** The sheet's address and funds, as the web's Invest deposit sheet shows them. */
export function selectInvestDepositView(
  { id, asset, symbol, coins, facts }: InvestDepositFacts,
  address: string,
  funded: bigint | undefined,
  record: SipaDeposit | undefined,
): InvestDepositView {
  const units = (atomic: bigint) => assetFigure(atomic, asset.decimals, symbol)
  const funds = selectInvestDepositFunds(record, asset, coins)
  const limits = selectInvestDepositLimits(facts, UNCHECKED)
  const outcome =
    funded === undefined ? undefined : selectInvestDepositOutcome(funded, funds, facts, limits)
  const landed = funded !== undefined && funds.credited > 0n && sipaSweepsReceived(record)
  return {
    id,
    address: getAddress(address),
    ...(funded !== undefined && { funded: true as const }),
    ...(outcome?.arriving !== undefined && { arriving: units(outcome.arriving) }),
    ...(landed && { arrived: units(funds.credited) }),
    ...(outcome?.problem === "limit" && { overLimit: true as const }),
  }
}

export interface InvestDeposits {
  deposit(ask: { id: string }): Promise<InvestDepositOffer>
  view: ReadonlyStore<InvestDepositView | undefined>
  close(): void
}

/**
 * The account's Invest deposit sheet. Each `deposit` waits until the relayer was told of the
 * account's deposit address, then replaces the last one's flow, which watches what the address takes
 * in of the asset. One still waiting when a newer one is asked for fails as `aborted`.
 */
export function openInvestDeposits(
  session: Session,
  tag: string,
  account: string,
  tokens: QueryEntry<DepositTokens>,
  spotAssets: QueryEntry<readonly SpotAsset[]>,
  words: Readonly<Record<string, AssetWords>>,
): InvestDeposits {
  const { identity, page, registrations, sipaAddresses, sipaDeposits, sipaPipeline } = session
  if (!sipaAddresses || !sipaPipeline)
    throw new WalletError("invariant", "the Session hands out no deposit address")
  const shown = memoryStore<InvestDepositView | undefined>(undefined)
  let open: AbortController | undefined
  /** A derivation in flight, which a second ask joins rather than deriving its own. */
  let deriving: Promise<DepositAddress> | undefined
  /**
   * The address for a deposit of `token`: the last one handed out that no funds reached, else a new
   * one, as Add money's. Its broadcast may still be owed: `announced` waits for it.
   */
  const handOut = async (token: string): Promise<DepositAddress> => {
    const [records, tuple] = await Promise.all([
      loadRecords(sipaDeposits.view),
      page.chain.oxideTuple.read(),
    ])
    const routeTokens = await sipaPoolRouteTokens(page, tuple)
    // The relayer sweeps only the tokens a broadcast named. One sent before the table took another,
    // such as ETH, would leave it at the address. One not sent yet names the table's as it goes.
    const swept = records.filter(
      ({ broadcast }) =>
        (broadcast?.state !== "landed" && broadcast?.state !== "sent") ||
        routeTokens.every((t) => broadcast.tokens?.includes(t as Address)),
    )
    const now = page.now()
    const last = shownUnfunded(swept, account, now, tuple, token)
    if (!last)
      return (deriving ??= sipaAddresses.depositAddress(tag).finally(() => (deriving = undefined)))
    await sipaDeposits.apply(last, { type: "shown", at: now })
    return { address: getAddress(last), name: tag }
  }
  return {
    async deposit({ id }) {
      if (registrationDepositOwed(session))
        throw new WalletError("invariant", "the account owes its registration deposit")
      // Taken before the reads, so the last request asked wins, not the last to finish reading.
      open?.abort()
      const opened = (open = new AbortController())
      const checkOpen = () => {
        if (opened.signal.aborted)
          throw new WalletError("aborted", `the deposit into ${id} was replaced or closed`)
      }
      const asset = (await spotAssets.read()).find((a) => a.id === id)
      if (!asset) throw new WalletError("invariant", `no investing asset ${id}`)
      const coin = investDepositCoin(await tokens.read(), asset)
      if (!coin) throw new WalletError("invariant", `no deposit takes ${id}`)
      const [facts, minutes] = await Promise.all([
        loadDepositDisplayFacts(page, coin),
        arrivalMinutes(session),
      ])
      checkOpen()
      const { address, name, source } = await handOut(coin.address)
      await announced(session, address)
      checkOpen()
      const symbol = assetSymbol(words, id)
      const held: InvestDepositFacts = {
        id,
        asset,
        symbol,
        coins: [coin.address, asset.held.underlying],
        facts,
      }
      // The flow is handed the announced address, so it watches and reports only one that shows.
      const handed = { ...sipaAddresses, depositAddress: async () => ({ address, name, source }) }
      const flow = openInvestDepositFlow(
        {
          identity,
          page,
          registrations: { ...registrations, view: REGISTERED },
          sipaAddresses: handed,
          sipaDeposits,
        },
        asset,
        held.coins,
      )
      const view = derived([flow.state, sipaDeposits.view] as const, ({ funded }, deposits) =>
        selectInvestDepositView(held, address, funded, selectSipaDeposit(deposits, address)),
      )
      const off = view.subscribe(() => shown.set(view.get()))
      opened.signal.addEventListener("abort", off)
      flow.start(opened.signal)
      shown.set(view.get())
      const units = (atomic: bigint) => assetFigure(atomic, asset.decimals, symbol)
      return {
        coin: coin.symbol,
        symbol,
        fee: units(facts.sweepFeeAtomic),
        // Read terms always give limits.
        max: units((selectInvestDepositLimits(facts, UNCHECKED) as InvestDepositLimits).max),
        minutes: minutes(),
      }
    },
    // Subscribed through the pipeline's `observedAt`, so the check reads L1 while the app watches.
    view: derived([shown.readonly, sipaPipeline.observedAt] as const, (view) => view),
    close: () => open?.abort(),
  }
}
