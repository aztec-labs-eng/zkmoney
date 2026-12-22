// An Invest deposit sheet's address and what it takes in, as the web's Invest deposit sheet runs it.
import { WalletError } from "@obsidion/core/errors"
import {
  derived,
  loadDepositDisplayFacts,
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
import { registrationDepositOwed } from "@obsidion/wallet-features/flows/registration/openRegistration"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import { assetFigure } from "@obsidion/wallet-features/format"
import { getAddress } from "viem"
import type { InvestDepositOffer, InvestDepositView } from "../protocol/invest"
import { arrivalMinutes } from "./deposits"

/** The limits read once per sheet. Capacity is not read: the sheet shows the most one deposit sends. */
const UNCHECKED = { kind: "checking" } as const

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
  handed: { address?: { address: string }; failed: boolean },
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
    ...(handed.address && { address: getAddress(handed.address.address) }),
    ...(handed.failed && { failed: true as const }),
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
 * The account's Invest deposit sheet. Each `deposit` replaces the last one's flow, which hands out
 * the account's deposit address and watches what it takes in of the asset. One still reading when a
 * newer one is asked for fails as `aborted`.
 */
export function openInvestDeposits(
  session: Session,
  tokens: QueryEntry<DepositTokens>,
  spotAssets: QueryEntry<readonly SpotAsset[]>,
  words: Readonly<Record<string, AssetWords>>,
): InvestDeposits {
  const { sipaPipeline } = session
  if (!sipaPipeline) throw new WalletError("invariant", "the Session watches no deposit address")
  const shown = memoryStore<InvestDepositView | undefined>(undefined)
  let open: AbortController | undefined
  return {
    async deposit({ id }) {
      if (registrationDepositOwed(session))
        throw new WalletError("invariant", "the account owes its registration deposit")
      // Taken before the reads, so the last request asked wins, not the last to finish reading.
      open?.abort()
      const opened = (open = new AbortController())
      const asset = (await spotAssets.read()).find((a) => a.id === id)
      if (!asset) throw new WalletError("invariant", `no investing asset ${id}`)
      const coin = investDepositCoin(await tokens.read(), asset)
      if (!coin) throw new WalletError("invariant", `no deposit takes ${id}`)
      const [facts, minutes] = await Promise.all([
        loadDepositDisplayFacts(session.page, coin),
        arrivalMinutes(session),
      ])
      if (opened.signal.aborted)
        throw new WalletError("aborted", `the deposit into ${id} was replaced or closed`)
      const symbol = assetSymbol(words, id)
      const held: InvestDepositFacts = {
        id,
        asset,
        symbol,
        coins: [coin.address, asset.held.underlying],
        facts,
      }
      const flow = openInvestDepositFlow(session, asset, held.coins)
      const view = derived(
        [flow.state, flow.handOut.state, session.sipaDeposits.view] as const,
        ({ funded }, handed, deposits) =>
          selectInvestDepositView(
            held,
            handed,
            funded,
            handed.address && selectSipaDeposit(deposits, handed.address.address),
          ),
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
        minutes,
      }
    },
    // Subscribed through the pipeline's `observedAt`, so the check reads L1 while the app watches.
    view: derived([shown.readonly, sipaPipeline.observedAt] as const, (view) => view),
    close: () => open?.abort(),
  }
}
