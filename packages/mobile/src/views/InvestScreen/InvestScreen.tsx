import type {
  EngineInvest,
  EngineInvestLine,
  InvestTimeframe,
} from "@obsidion/mobile-engine/protocol"
import { useState, type ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import {
  ActivityRowSkeleton,
  Button,
  Card,
  Chip,
  ChipRow,
  CoinIcon,
  DetailRows,
  Divider,
  EmptyState,
  PriceChart,
  Shimmer,
  size,
  skeleton,
  SkeletonBlock,
  space,
  Text,
} from "@obsidion/mobile-ds"
import { useEngineReply } from "../../hooks/useEngineReply"
import { dollars } from "../../logic/amount/amount"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { investFigure } from "../../logic/invest/invest"
import { BalanceHead, type BalancePage, type BalancePager } from "../BalanceHead/BalanceHead"
import { copy as balanceCopy } from "../BalanceHead/BalanceHead.copy"
import { copy } from "./InvestScreen.copy"

interface Props {
  engine: EngineClient
  /** Absent until the page reads Invest: the page draws as skeletons. */
  invest?: EngineInvest
  /** The figures show as dots, as the web wallet's eye hides them. */
  hidden: boolean
  onHide(hidden: boolean): void
  /** A payment's notice, under the head. */
  notice?: ReactNode
  /** The tab bar's tabs, as dots under the figure. */
  pager: BalancePager
  /** Opens the deposit address of an asset the account can deposit. */
  onDeposit(line: EngineInvestLine): void
  /** Opens the withdraw sheet of an asset the account holds some of. */
  onWithdraw(line: EngineInvestLine): void
}

/** Invest's head: what the account's investing assets are worth. */
export function investHead(invest: EngineInvest | undefined): BalancePage {
  return { label: copy.label, spoken: copy.label, figure: investFigure(invest) }
}

/**
 * Invest's tab, as the web's Invest page: each investing asset the profile lists, with what the
 * account holds of it, its price, how the price moved today and its chart, then what it is and its
 * market figures. A delisted asset the account still holds shows its holding and price alone. Until
 * the page has an asset to show, it says Invest is coming.
 */
export function InvestScreen({
  engine,
  invest,
  hidden,
  onHide,
  notice,
  pager,
  onDeposit,
  onWithdraw,
}: Props) {
  return (
    <>
      <BalanceHead hidden={hidden} onHide={onHide} pager={pager} />
      {notice}
      {invest && !invest.available ? (
        <Card>
          <EmptyState icon="coins" title={copy.comingSoon} body={copy.body} />
        </Card>
      ) : invest?.lines.length ? (
        invest.lines.map((line) => (
          <AssetSection
            key={line.id}
            engine={engine}
            line={line}
            hidden={hidden}
            onDeposit={() => onDeposit(line)}
            onWithdraw={() => onWithdraw(line)}
          />
        ))
      ) : invest?.failed ? (
        <Text tone="secondary" accessibilityRole="alert">
          {copy.failed}
        </Text>
      ) : (
        <Card>
          <ActivityRowSkeleton rows={2} />
        </Card>
      )}
    </>
  )
}

/** One investing asset: its holding and price on a card, then its facts. */
function AssetSection({
  engine,
  line,
  hidden,
  onDeposit,
  onWithdraw,
}: {
  engine: EngineClient
  line: EngineInvestLine
  hidden: boolean
  onDeposit(): void
  onWithdraw(): void
}) {
  return (
    <View style={styles.section}>
      <Card>
        <Holding line={line} hidden={hidden} />
        <Divider />
        <AssetPrice engine={engine} line={line} />
      </Card>
      <View style={styles.actions}>
        {/* ponytail: every listed asset has a deposit route today (ETH wraps into WETH); gate on
            the engine's deposit tokens, as the web does, once one has none. */}
        {!line.delisted && (
          <View style={styles.action}>
            <Button icon="arrow-down-left-bold" title={copy.actions.deposit} onPress={onDeposit} />
          </View>
        )}
        {/* As the web's, a delisted asset the account holds can still be withdrawn. */}
        {!!line.units && BigInt(line.units) > 0n && (
          <View style={styles.action}>
            <Button
              icon="arrow-up-right-bold"
              buttonStyle="secondary"
              title={copy.actions.withdraw}
              onPress={onWithdraw}
            />
          </View>
        )}
      </View>
      {!line.delisted && <AssetFacts engine={engine} line={line} />}
    </View>
  )
}

/**
 * What the account holds of an asset: its coin, its name over the units, and their worth, as the
 * web's Invest card shows it: a skeleton until the units are read, and "Not priced yet" for units
 * with no price.
 */
function Holding({ line, hidden }: { line: EngineInvestLine; hidden: boolean }) {
  const name = line.words?.name ?? line.symbol
  const worth =
    line.units === undefined
      ? undefined
      : line.value
      ? dollars(line.value.atomic, line.value.decimals)
      : BigInt(line.units) === 0n
      ? dollars("0", 2)
      : copy.unpriced
  const units = hidden ? undefined : line.unitsText
  const spoken = [name, hidden ? balanceCopy.hiddenSpoken : units, hidden ? undefined : worth]
  return (
    <View style={styles.line} accessible accessibilityLabel={spoken.filter(Boolean).join(", ")}>
      <CoinIcon symbol={line.symbol} size={DISC} />
      <View style={styles.text}>
        <Text variant="label">{name}</Text>
        {units && (
          <Text variant="caption" tone="secondary">
            {units}
          </Text>
        )}
      </View>
      {hidden ? (
        <Text variant="label">{copy.hidden}</Text>
      ) : worth ? (
        <Text variant="label">{worth}</Text>
      ) : (
        <Shimmer style={skeleton.amount}>
          <SkeletonBlock {...skeleton.amount} />
        </Shimmer>
      )}
    </View>
  )
}

/** The chart's spans, as the web's chart offers them, and the one it opens on. */
const TIMEFRAMES: readonly InvestTimeframe[] = ["1H", "1D", "1W", "1M", "1Y"]
const OPENS_ON: InvestTimeframe = "1D"

/** How often the chart is read again while it shows, as the page reads the prices. */
const CHART_REFRESH_MS = 60_000

/**
 * An asset's price, how it moved today, and its chart over a span the person picks. A finger on the
 * chart shows the price under it, and when, in place of the live price and the day's move.
 */
function AssetPrice({ engine, line }: { engine: EngineClient; line: EngineInvestLine }) {
  const [timeframe, setTimeframe] = useState(OPENS_ON)
  const [point, setPoint] = useState<number>()
  const { value: chart, failure } = useEngineReply(
    engine,
    "investChart",
    { id: line.id, timeframe },
    CHART_REFRESH_MS,
  )
  const drawn = chart && "points" in chart ? chart : undefined
  const pointed = point === undefined ? undefined : drawn?.points[point]
  const { move, symbol } = line
  return (
    <View style={styles.price}>
      <Text variant="caption" tone="secondary">
        {fill(copy.price, { symbol })}
      </Text>
      {pointed ? (
        <Text variant="title">{pointed.price}</Text>
      ) : line.priceFailed ? (
        <Text tone="secondary" accessibilityRole="alert">
          {copy.priceFailed}
        </Text>
      ) : line.price === undefined ? (
        <Shimmer style={skeleton.price}>
          <SkeletonBlock {...skeleton.price} />
        </Shimmer>
      ) : (
        <Text variant="title">{line.price}</Text>
      )}
      {pointed ? (
        <Text variant="caption" tone="secondary">
          {pointed.when}
        </Text>
      ) : (
        move && (
          <Text
            variant="captionMed"
            tone={
              move.direction === "up" ? "good" : move.direction === "down" ? "bad" : "secondary"
            }
          >
            {move.direction === "flat"
              ? copy.move.flat
              : fill(copy.move[move.direction], { usd: move.usd, percent: move.percent })}
          </Text>
        )
      )}
      <View style={styles.chart}>
        {failure || (chart && "failed" in chart) ? (
          <Text tone="secondary" accessibilityRole="alert">
            {copy.chartFailed}
          </Text>
        ) : drawn ? (
          <PriceChart
            values={drawn.points.map((p) => Number(p.usd))}
            tone={drawn.direction}
            label={fill(copy.chart, { symbol, timeframe })}
            point={point}
            pointText={pointed && `${pointed.price}, ${pointed.when}`}
            onPoint={setPoint}
          />
        ) : (
          <Shimmer>
            <SkeletonBlock width="100%" height={size.chart} />
          </Shimmer>
        )}
      </View>
      <ChipRow>
        {TIMEFRAMES.map((span) => (
          <Chip
            key={span}
            label={span}
            active={span === timeframe}
            onPress={() => {
              setPoint(undefined)
              setTimeframe(span)
            }}
          />
        ))}
      </ChipRow>
    </View>
  )
}

/** What an asset is, from the profile's words, and its market figures once read. */
function AssetFacts({ engine, line }: { engine: EngineClient; line: EngineInvestLine }) {
  const { value: market } = useEngineReply(engine, "investMarket", { id: line.id })
  const about = line.words?.about
  return (
    <>
      {about && (
        <View style={styles.section}>
          <Text variant="section" accessibilityRole="header">
            {fill(copy.about, { symbol: line.symbol })}
          </Text>
          <Text tone="secondary">{about}</Text>
        </View>
      )}
      {market && (
        <View style={styles.section}>
          <Text variant="section" accessibilityRole="header">
            {copy.market.title}
          </Text>
          <Card>
            <DetailRows
              rows={[
                [copy.market.marketCap, market.marketCap],
                [copy.market.volume, market.volume24h],
                [copy.market.fullyDiluted, market.fullyDiluted],
                [copy.market.supply, market.totalSupply],
              ]}
            />
          </Card>
        </View>
      )}
    </>
  )
}

/** Paper's account mark, in points, as Accounts draws it. */
const DISC = 40

const styles = StyleSheet.create({
  section: { gap: space[12] },
  actions: { flexDirection: "row", gap: space[16] },
  action: { flex: 1 },
  line: { flexDirection: "row", alignItems: "center", gap: space[16], padding: space[16] },
  text: { flex: 1, gap: space[2] },
  price: { gap: space[4], padding: space[16] },
  chart: { marginVertical: space[12] },
})
