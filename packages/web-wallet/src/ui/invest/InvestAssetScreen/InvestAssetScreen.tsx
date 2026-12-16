import { useState, type ReactNode } from "react"
import { Navigate, useNavigate, useParams } from "react-router-dom"
import {
  BalanceHeroCard,
  PageHeader,
  Section,
  SectionHeader,
  SegmentedControl,
  Shimmer,
  SkeletonBlock,
  Spinner,
  Icon,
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
import { useDayChanges, useInvest } from "@obsidion/wallet-features/flows/invest/useInvest"
import {
  chartPointView,
  selectChartView,
  selectMarketView,
  selectPriceView,
  worthMove,
} from "@obsidion/wallet-features/flows/invest/investView"
import {
  arrivalAt,
  movesAsset,
  selectArriving,
} from "@obsidion/wallet-features/flows/invest/investAsset"
import { formatTimeLabel, localDay } from "@obsidion/wallet-features/dateLabels"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import { assetFigure, usdAtomicFloor } from "@obsidion/wallet-features/format"
import copy from "@obsidion/wallet-features/invest/InvestAssetScreen/InvestAssetScreen.copy"
import { useSession } from "../../../session/session"
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { fmt } from "../../../lib/fmt"
import { HIDDEN_BALANCE, splitCents } from "../../parts/format"
import { ACTIVITY_PATH, INVEST_PATH } from "../../shell/navPaths"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../activity/ActivityDetailHost/ActivityDetailHost"
import { ActivityFeedEntry } from "../../activity/ActivityFeedEntry/ActivityFeedEntry"
import { useVaultFaces } from "../../savings/vaultFaces"
import { InvestSheets, useInvestActions } from "../InvestSheets/InvestSheets"
import { PriceChart } from "../PriceChart/PriceChart"
import styles from "./InvestAssetScreen.module.css"

const OPENS_ON: PriceTimeframe = "1D"

const TIMEFRAMES = PRICE_TIMEFRAMES.map((value) => ({ value, label: value }))

/** The rows of the asset's activity the page shows before View all. */
const PREVIEW_ROWS = 3

/** A resource's address as its tile shows it: no scheme and no trailing slash. */
const shownUrl = (url: string) => url.replace(/^https:\/\//, "").replace(/\/$/, "")

/** An investing asset's page: what the account holds of it, its market, what it is, and its activity. */
export function InvestAssetScreen({
  openMigrationDialog,
  orders,
}: {
  /** Opens the upgrade dialog, for an account that must upgrade before it deposits. */
  openMigrationDialog: () => void
  /** The asset's orders that still run, which Activity draws. */
  orders?: (asset: string) => ReactNode
}) {
  const { assetId } = useParams()
  const invest = useInvest(useSession())
  const line = invest.lines.find((l) => l.asset.id === assetId)
  if (!line)
    return invest.lines.length > 0 || invest.failed ? (
      <Navigate to={INVEST_PATH} replace />
    ) : (
      <Shimmer active>
        <SkeletonBlock width="100%" height={420} radius={16} />
      </Shimmer>
    )
  return (
    <ActivityDetailHost>
      <AssetPage line={line} openMigrationDialog={openMigrationDialog} orders={orders} />
    </ActivityDetailHost>
  )
}

function AssetPage({
  line,
  openMigrationDialog,
  orders,
}: {
  line: InvestLineFigures
  openMigrationDialog: () => void
  orders?: (asset: string) => ReactNode
}) {
  const navigate = useNavigate()
  const session = useSession()
  const { database, device, page } = session
  const hidden = useStore(device, (s) => s.hideBalances)
  const { asset, units, value } = line
  const words = page.config.investCopy[asset.id]
  const symbol = assetSymbol(page.config.investCopy, asset.id)
  const name = words?.name ?? symbol
  const [change] = useDayChanges(page, [line])
  const actions = useInvestActions(openMigrationDialog)
  const { feed } = useActivityHost()
  const arriving = selectArriving(feed.items, asset)
  const grid = useStore(arriving ? page.slotGrid : UNREAD)
  const held = (units ?? 0n) > 0n
  const onBuy = actions.buy(line)
  const onSell = actions.sell(line)
  const onDeposit = actions.deposit(line)
  const onWithdraw = actions.withdraw(line)
  // Money on its way can't leave yet: Withdraw shows, off, with why.
  const waiting = !held && !!arriving
  const heroActions: HomeQuickAction[] = [
    ...(onBuy ? [{ title: copy.actions.buy, icon: "plus", onClick: onBuy }] : []),
    ...(onSell ? [{ title: copy.actions.sell, icon: "minus", onClick: onSell }] : []),
    ...(onDeposit
      ? [{ title: copy.actions.deposit, icon: "arrow-down-line", onClick: onDeposit }]
      : []),
    ...(onWithdraw || waiting
      ? [
          {
            title: copy.actions.withdraw,
            icon: "arrow-right-up-line",
            onClick: onWithdraw,
            disabled: waiting,
          },
        ]
      : []),
  ]
  const worth = value ?? (units === 0n ? 0n : undefined)
  const figure = hidden
    ? { amount: HIDDEN_BALANCE }
    : waiting && arriving
    ? { amount: assetFigure(arriving.units, asset.decimals, symbol) }
    : worth === undefined
    ? units === undefined
      ? undefined
      : { amount: copy.unpriced }
    : splitCents(usdAtomicFloor(worth))
  const move =
    held && value !== undefined && change?.status === "ready" && !hidden
      ? worthMove(value, change.value)
      : undefined
  const arrivingLine =
    arriving &&
    (grid.status === "ready"
      ? fmt(copy.arriving, { time: formatTimeLabel(arrivalAt(grid.value, arriving.since)) })
      : copy.arrivingSoon)
  const rows = feed.items.filter((item) => movesAsset(item, asset))
  const vaultNames = useVaultFaces()
  return (
    <>
      <div className={styles.page} data-testid="invest-asset" data-asset={asset.id}>
        <PageHeader
          title={name}
          currency={copy.currency}
          back={{ label: copy.back, onClick: () => navigate(INVEST_PATH) }}
          hideBalance={{
            hidden,
            label: copy.toggleBalance,
            onToggle: () => void savePrefs(database, { hideBalances: String(!hidden) }),
          }}
        />
        <div className={waiting ? styles.waiting : undefined}>
          <BalanceHeroCard
            amount={figure?.amount ?? ""}
            fraction={figure?.fraction}
            loading={figure === undefined}
            amountTestId="invest-asset-value"
            caption={
              <span className={styles.caption}>
                {!waiting && units !== undefined && (
                  <span data-testid="invest-asset-units">
                    {hidden ? symbol : assetFigure(units, asset.decimals, symbol)}
                  </span>
                )}
                {move && move.direction !== "flat" && (
                  <span className={styles[move.direction]} data-testid="invest-asset-move">
                    {fmt(copy.move[move.direction], move)}
                  </span>
                )}
                {arrivingLine && (
                  <span className={styles.arriving} data-testid="invest-asset-arriving">
                    <Spinner size={14} />
                    {arrivingLine}
                  </span>
                )}
              </span>
            }
            actions={heroActions}
          >
            {waiting && (
              <p className={styles.reason} data-testid="invest-asset-withdraw-later">
                {copy.withdrawLater}
              </p>
            )}
          </BalanceHeroCard>
        </div>
        {orders?.(asset.id)}
        <Section>
          <SectionHeader title={copy.marketTitle} />
          <AssetPrice asset={asset} symbol={symbol} />
        </Section>
        <AboutAsset
          asset={asset}
          name={name}
          symbol={symbol}
          about={words?.about}
          resources={words?.resources}
        />
        {(!feed.hydrated || rows.length > 0) && (
          <Section>
            <SectionHeader
              title={copy.activity}
              action={
                feed.hydrated
                  ? {
                      label: copy.viewAll,
                      onClick: () =>
                        navigate(`${ACTIVITY_PATH}?asset=${encodeURIComponent(asset.id)}`),
                    }
                  : undefined
              }
            />
            <div className={styles.rows}>
              {rows.slice(0, PREVIEW_ROWS).map((item) => (
                <ActivityFeedEntry
                  key={item.id}
                  item={item}
                  source={{ vaults: vaultNames, config: page.config, ensNames: page.chain.ensName }}
                />
              ))}
            </div>
          </Section>
        )}
      </div>
      <InvestSheets sheets={actions.sheets} onClose={actions.close} />
    </>
  )
}

/** One token's price, how it moved today, and its chart over a timeframe the user picks. */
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
    <div className={styles.card}>
      <div className={styles.priceHead}>
        <div className={styles.priceSide}>
          <p className={styles.strong}>{fmt(copy.unit, { symbol })}</p>
          <p className={styles.note}>{copy.priceLabel}</p>
        </div>
        <div className={`${styles.priceSide} ${styles.end}`}>
          {pointed ? (
            <p className={styles.strong} data-testid="invest-chart-price">
              {pointed.price}
            </p>
          ) : price.failed ? (
            <p className={styles.note} role="status" data-testid="invest-price-failed">
              {copy.priceFailed}
            </p>
          ) : price.price === undefined ? (
            <Shimmer active>
              <SkeletonBlock width={110} height={20} radius={6} />
            </Shimmer>
          ) : (
            <p className={styles.strong} data-testid="invest-price">
              {price.price}
            </p>
          )}
          {pointed ? (
            <p className={styles.note} data-testid="invest-chart-when">
              {pointed.when}
            </p>
          ) : (
            move && (
              <p
                className={`${styles.note} ${styles[move.direction] ?? ""}`}
                data-testid="invest-move"
              >
                {move.direction === "flat"
                  ? copy.move.flat
                  : fmt(copy.priceMove[move.direction], move)}
              </p>
            )
          )}
        </div>
      </div>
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

/** What the asset is, from the profile's words, its market figures once read, and its resources. */
function AboutAsset({
  asset,
  name,
  symbol,
  about,
  resources = [],
}: {
  asset: SpotAsset
  name: string
  symbol: string
  about?: string
  resources?: readonly { label: string; url: string }[]
}) {
  const { assetMarkets } = useSession().page
  const market = selectMarketView(
    useStore(asset.market ? assetMarkets(asset.market.id) : UNREAD),
    symbol,
  )
  if (!about && !market && resources.length === 0) return null
  const rows = market && [
    { label: copy.market.marketCap, value: market.marketCap },
    { label: copy.market.volume, value: market.volume24h },
    { label: copy.market.fullyDiluted, value: market.fullyDiluted },
    { label: copy.market.supply, value: market.totalSupply },
  ]
  return (
    <section className={`${styles.card} ${styles.about}`} data-testid="invest-about">
      <h2 className={styles.title}>{fmt(copy.about, { name })}</h2>
      <div className={styles.aboutBody}>
        {about && <p className={styles.aboutText}>{about}</p>}
        {rows && (
          <dl className={styles.facts} data-testid="invest-market">
            {rows.map(({ label, value }) => (
              <div key={label} className={styles.fact}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      {resources.length > 0 && (
        <div className={styles.resources}>
          <h3 className={styles.subtitle}>{copy.resources}</h3>
          <div className={styles.tiles}>
            {resources.map(({ label, url }) => (
              <a
                key={url}
                className={`zkm-pressable zkm-hover ${styles.tile}`}
                href={url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span className={styles.tileText}>
                  <span className={styles.tileLabel}>{label}</span>
                  <span className={styles.tileUrl}>{shownUrl(url)}</span>
                </span>
                <Icon name="arrow-right-up-line" size={16} />
              </a>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
