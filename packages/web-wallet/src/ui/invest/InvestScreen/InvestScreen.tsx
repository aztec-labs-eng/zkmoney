import { Fragment, useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  BalanceHeroCard,
  ComingSoonCard,
  Icon,
  PageHeader,
  SegmentedControl,
  Shimmer,
  SkeletonBlock,
  TextLink,
  type HomeQuickAction,
} from "@obsidion/web-ds"
import {
  PRICE_TIMEFRAMES,
  UNREAD,
  type InvestLineFigures,
  type PriceTimeframe,
  type SpotAsset,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { investOpen, useInvest } from "@obsidion/wallet-features/flows/invest/useInvest"
import { useDepositTokens } from "@obsidion/wallet-features/flows/sipa/useDepositTokens"
import { investDepositCoin } from "@obsidion/wallet-features/flows/invest/investDeposit"
import {
  chartPointView,
  selectChartView,
  selectMarketView,
  selectPriceView,
} from "@obsidion/wallet-features/flows/invest/investView"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import { assetFigure, usdAtomicFloor } from "@obsidion/wallet-features/format"
import { useSession } from "../../../session/session"
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { fmt } from "../../../lib/fmt"
import { HIDDEN_BALANCE } from "../../parts/format"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { InvestDepositSheet } from "../InvestDepositSheet/InvestDepositSheet"
import { ActivityDetailHost } from "../../activity/ActivityDetailHost/ActivityDetailHost"
import type { TradeSide } from "@obsidion/wallet-features/flows/invest/investTrade"
import { InvestOrders } from "../InvestOrders/InvestOrders"
import { InvestTradeSheet } from "../InvestTradeSheet/InvestTradeSheet"
import { InvestWithdrawSheet } from "../InvestWithdrawSheet/InvestWithdrawSheet"
import { PriceChart } from "../PriceChart/PriceChart"
import copy from "@obsidion/wallet-features/invest/InvestScreen/InvestScreen.copy"
import styles from "./InvestScreen.module.css"

/** Where a deposit goes while the account is not ready for one: the page that says what it waits on. */
const DEPOSIT_PATH = "/deposit"

const OPENS_ON: PriceTimeframe = "1D"

const TIMEFRAMES = PRICE_TIMEFRAMES.map((value) => ({ value, label: value }))

/** An asset's price, how it moved today, and its chart over a timeframe the user picks. */
function AssetPrice({ asset, symbol }: { asset: SpotAsset; symbol: string }) {
  const { assetPrices, wallClock } = useSession().page
  const { coin } = asset.price
  const [timeframe, setTimeframe] = useState(OPENS_ON)
  const [point, setPoint] = useState<number>()
  const today = useStore(wallClock, localDay)
  const price = selectPriceView(
    useStore(assetPrices.price(coin)),
    useStore(assetPrices.dayChange(coin)),
  )
  const chart = selectChartView(useStore(assetPrices.chart(coin, timeframe)))
  // The chart's point under the pointer, shown in place of the live price while it is there.
  const pointed =
    typeof chart === "object" && point !== undefined
      ? chartPointView(chart, point, timeframe, today)
      : undefined
  const { move } = price
  return (
    <div className={styles.price}>
      <p className={styles.label}>{fmt(copy.price, { symbol })}</p>
      {pointed ? (
        <p className={styles.figure} data-testid="invest-chart-price">
          {pointed.price}
        </p>
      ) : price.failed ? (
        <p className={styles.note} role="status" data-testid="invest-price-failed">
          {copy.priceFailed}
        </p>
      ) : price.price === undefined ? (
        <Shimmer active>
          <SkeletonBlock width={180} height={38} radius={8} />
        </Shimmer>
      ) : (
        <p className={styles.figure} data-testid="invest-price">
          {price.price}
        </p>
      )}
      {pointed ? (
        <p className={styles.note} data-testid="invest-chart-when">
          {pointed.when}
        </p>
      ) : (
        move && (
          <p className={`${styles.note} ${styles[move.direction] ?? ""}`} data-testid="invest-move">
            {move.direction === "flat" ? copy.move.flat : fmt(copy.move[move.direction], move)}
          </p>
        )
      )}
      <div className={styles.chart}>
        {chart === "failed" ? (
          <p className={styles.note} role="status" data-testid="invest-chart-failed">
            {copy.chartFailed}
          </p>
        ) : chart === undefined ? (
          <Shimmer active>
            <SkeletonBlock width="100%" height={180} radius={12} />
          </Shimmer>
        ) : (
          <PriceChart
            prices={chart.prices}
            tone={chart.direction}
            label={fmt(copy.chart, { symbol, timeframe })}
            point={point}
            pointText={pointed && [pointed.price, pointed.when].join(", ")}
            onPoint={setPoint}
          />
        )}
      </div>
      <div className={styles.range}>
        <SegmentedControl
          variant="pills"
          options={TIMEFRAMES}
          value={timeframe}
          onChange={(next) => {
            setPoint(undefined)
            setTimeframe(next)
          }}
          ariaLabel={copy.timeframes}
        />
      </div>
    </div>
  )
}

/** What an asset is, from the profile's words, and its market figures once read. */
function AssetFacts({
  asset,
  symbol,
  about,
}: {
  asset: SpotAsset
  symbol: string
  about?: string
}) {
  const { assetMarkets } = useSession().page
  const market = selectMarketView(
    useStore(asset.market ? assetMarkets(asset.market.id) : UNREAD),
    symbol,
  )
  if (!about && !market) return null
  const rows = market && [
    { label: copy.market.marketCap, value: market.marketCap },
    { label: copy.market.volume, value: market.volume24h },
    { label: copy.market.fullyDiluted, value: market.fullyDiluted },
    { label: copy.market.supply, value: market.totalSupply },
  ]
  return (
    <div className={styles.facts}>
      {about && (
        <section className={styles.fact} data-testid="invest-about">
          <h2 className={styles.factTitle}>{fmt(copy.about, { symbol })}</h2>
          <p className={styles.factBody}>{about}</p>
        </section>
      )}
      {rows && (
        <section className={styles.fact} data-testid="invest-market">
          <h2 className={styles.factTitle}>{copy.market.title}</h2>
          <dl className={styles.factRows}>
            {rows.map(({ label, value }) => (
              <div key={label} className={styles.factRow}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  )
}

/** One investing asset: what the account holds of it and its worth, its actions, and its price. */
function AssetCard({
  line,
  symbol,
  hidden,
  onBuy,
  onSell,
  onDeposit,
  onWithdraw,
}: {
  line: InvestLineFigures
  symbol: string
  hidden: boolean
  /** Unset while the profile names no trade for the asset, or no longer lists it. */
  onBuy?: () => void
  /** Unset while the profile names no trade for the asset, or the account holds none of it. */
  onSell?: () => void
  /** Unset while the asset takes no deposit, as one the profile no longer lists. */
  onDeposit?: () => void
  /** Unset while the account holds none of the asset. */
  onWithdraw?: () => void
}) {
  const { asset, units, value } = line
  const worth = value ?? (units === 0n ? 0n : undefined)
  const actions: HomeQuickAction[] = [
    ...(onBuy ? [{ title: copy.actions.buy, icon: "plus", onClick: onBuy } as const] : []),
    ...(onSell ? [{ title: copy.actions.sell, icon: "minus", onClick: onSell } as const] : []),
    ...(onDeposit
      ? [{ title: copy.actions.deposit, icon: "arrow-down-line", onClick: onDeposit } as const]
      : []),
    ...(onWithdraw
      ? [
          {
            title: copy.actions.withdraw,
            icon: "arrow-right-up-line",
            onClick: onWithdraw,
          } as const,
        ]
      : []),
  ]
  return (
    <BalanceHeroCard
      amount={hidden ? HIDDEN_BALANCE : worth === undefined ? copy.unpriced : usdAtomicFloor(worth)}
      loading={!hidden && units === undefined}
      amountTestId="invest-value"
      caption={
        <span data-testid="invest-units">
          {hidden || units === undefined
            ? fmt(copy.price, { symbol })
            : assetFigure(units, asset.decimals, symbol)}
        </span>
      }
      actions={actions}
    >
      <AssetPrice asset={asset} symbol={symbol} />
    </BalanceHeroCard>
  )
}

/**
 * Invest: each investing asset the profile lists, with its worth, its price, its deposit and its
 * withdrawal, then each delisted asset the account still holds, to withdraw. With neither, it shows
 * what Invest will do, with no way in.
 */
export function InvestScreen(props: {
  /** Opens the upgrade dialog, for an account that must upgrade before it deposits. */
  openMigrationDialog: () => void
}) {
  return (
    <ActivityDetailHost>
      <Invest {...props} />
    </ActivityDetailHost>
  )
}

function Invest({ openMigrationDialog }: { openMigrationDialog: () => void }) {
  const navigate = useNavigate()
  const session = useSession()
  const { database, device, page } = session
  const state = useActionState(session, page.demo.active())
  const guard = useScreenFlow({ state, page, openMigrationDialog }, openActionGuard).press
  const hidden = useStore(device, (s) => s.hideBalances)
  const invest = useInvest(session)
  const tokens = useDepositTokens(session)
  const [depositing, setDepositing] = useState<InvestLineFigures>()
  const [withdrawing, setWithdrawing] = useState<string>()
  const [trading, setTrading] = useState<{ asset: string; side: TradeSide }>()
  const today = useStore(page.wallClock, localDay)
  const quotes = session.investTradeQuote
  const symbolOf = ({ asset }: InvestLineFigures) => assetSymbol(page.config.investCopy, asset.id)
  // An account still claiming its name, or one that owes its registration, deposits on the page
  // that carries that step.
  const settled = state.named && !state.claimPending && !state.depositOwed

  if (!investOpen(page.config.invest, invest))
    return (
      <div className={styles.page} data-testid="invest">
        <PageHeader title={copy.title} />
        <ComingSoonCard icon="coins-line" title={copy.comingSoon} body={copy.body} />
      </div>
    )
  const first = invest.lines.find((line) => !line.delisted)
  const depositCoin = depositing && tokens && investDepositCoin(tokens, depositing.asset)
  // The line as it reads now: the sheet's balance follows the account's.
  const withdrawn = invest.lines.find((line) => line.asset.id === withdrawing)
  const traded = invest.lines.find((line) => line.asset.id === trading?.asset)
  const trade = (line: InvestLineFigures, side: TradeSide) =>
    quotes && line.asset.trade
      ? () => guard("withdraw", () => setTrading({ asset: line.asset.id, side }))
      : undefined
  return (
    <>
      <div
        className={styles.page}
        data-testid="invest"
        data-hydrated={invest.hydrated || undefined}
      >
        <PageHeader
          title={copy.title}
          currency={copy.currency}
          hideBalance={{
            hidden,
            label: copy.toggleBalance,
            onToggle: () => void savePrefs(database, { hideBalances: String(!hidden) }),
          }}
        />
        {invest.lines.length === 0 &&
          (invest.failed ? (
            <p className={styles.note} role="status" data-testid="invest-failed">
              {copy.failed}{" "}
              <TextLink testId="invest-retry" onClick={page.chain.spotAssets.refresh} inline>
                {copy.retry}
              </TextLink>
            </p>
          ) : (
            <Shimmer active>
              <SkeletonBlock width="100%" height={420} radius={16} />
            </Shimmer>
          ))}
        {invest.lines.map((line) => (
          <Fragment key={line.asset.id}>
            <AssetCard
              line={line}
              symbol={symbolOf(line)}
              hidden={hidden}
              onBuy={line.delisted ? undefined : trade(line, "buy")}
              onSell={line.units ? trade(line, "sell") : undefined}
              onDeposit={
                !line.delisted && tokens && investDepositCoin(tokens, line.asset)
                  ? () =>
                      guard("deposit", () =>
                        settled ? setDepositing(line) : navigate(DEPOSIT_PATH),
                      )
                  : undefined
              }
              onWithdraw={
                line.units
                  ? () => guard("withdraw", () => setWithdrawing(line.asset.id))
                  : undefined
              }
            />
            <InvestOrders asset={line.asset.id} now={today} />
            {!line.delisted && (
              <AssetFacts
                asset={line.asset}
                symbol={symbolOf(line)}
                about={page.config.investCopy?.[line.asset.id]?.about}
              />
            )}
          </Fragment>
        ))}
        {first && (
          <aside className={styles.soon} data-testid="invest-soon">
            <span className={styles.soonIcon}>
              <Icon name="coins-line" size={20} />
            </span>
            <div>
              <p className={styles.soonTitle}>
                {(first.asset.trade ? copy.more : copy.soon).title}
              </p>
              <p className={styles.soonBody}>
                {first.asset.trade
                  ? copy.more.body
                  : fmt(copy.soon.body, { symbol: symbolOf(first) })}
              </p>
            </div>
          </aside>
        )}
      </div>
      {depositing && depositCoin && (
        <InvestDepositSheet
          asset={depositing.asset}
          coin={depositCoin}
          onClose={() => setDepositing(undefined)}
        />
      )}
      {traded && trading && quotes && (
        <InvestTradeSheet
          line={traded}
          side={trading.side}
          quotes={quotes}
          onClose={() => setTrading(undefined)}
        />
      )}
      {withdrawn && (
        <InvestWithdrawSheet line={withdrawn} onClose={() => setWithdrawing(undefined)} />
      )}
    </>
  )
}
