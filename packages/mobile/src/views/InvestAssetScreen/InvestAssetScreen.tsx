import type { EngineInvestLine, InvestTimeframe } from "@obsidion/mobile-engine/protocol"
import assetCopy from "@obsidion/wallet-features/invest/InvestAssetScreen/InvestAssetScreen.copy"
import investCopy from "@obsidion/wallet-features/invest/InvestScreen/InvestScreen.copy"
import { useState } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import {
  Button,
  Callout,
  Card,
  Chip,
  ChipRow,
  CoinIcon,
  DetailRows,
  Divider,
  Icon,
  opacity,
  PriceChart,
  ScreenHeader,
  Shimmer,
  size,
  skeleton,
  SkeletonBlock,
  space,
  Text,
  usePalette,
} from "@obsidion/mobile-ds"
import { useEngineReply } from "../../hooks/useEngineReply"
import { dollars } from "../../logic/amount/amount"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { splitWords } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import { copy as balanceCopy } from "../BalanceHead/BalanceHead.copy"
import { copy as depositCopy } from "../DepositScreen/DepositScreen.copy"
import { copy } from "../InvestScreen/InvestScreen.copy"
import { RowFigure } from "../RowFigure/RowFigure"

interface Props {
  engine: EngineClient
  line: EngineInvestLine
  /** The figures show as dots, as the web wallet's eye hides them. */
  hidden: boolean
  onBack(): void
  /** Opens what the line's Deposit opens. */
  onDeposit(): void
  /** Opens the asset's withdraw sheet. */
  onWithdraw(): void
}

/**
 * An investing asset's page, which its row on Investments opens, as the web's asset page: what the
 * account holds of it, its price, how the price moved over the chart's span and its chart, its
 * Deposit and Withdraw, then what it is and its market figures. A delisted asset the account still
 * holds shows its holding and price alone.
 */
export function InvestAssetScreen({ engine, line, hidden, onBack, onDeposit, onWithdraw }: Props) {
  return (
    <>
      <ScreenHeader
        title={line.words?.name ?? line.symbol}
        backLabel={depositCopy.back}
        onBack={onBack}
      />
      <Card>
        <Holding line={line} hidden={hidden} />
        <Divider />
        <AssetPrice engine={engine} line={line} />
      </Card>
      <InvestButtons
        deposit={!line.delisted}
        onDeposit={line.deposit && onDeposit}
        onWithdraw={line.withdraw && onWithdraw}
      />
      {!line.delisted && <AssetFacts engine={engine} line={line} />}
    </>
  )
}

/**
 * Deposit and Withdraw side by side, each off while it has nothing to open, so neither moves as its
 * asset is read. `deposit` is false for a delisted asset, whose Withdraw stands alone.
 */
export function InvestButtons({
  deposit,
  onDeposit,
  onWithdraw,
}: {
  deposit: boolean
  onDeposit?(): void
  onWithdraw?(): void
}) {
  return (
    <View style={styles.actions}>
      {deposit && (
        <View style={styles.action}>
          <Button
            icon="arrow-down-left-bold"
            title={investCopy.actions.deposit}
            isDisabled={!onDeposit}
            onPress={() => onDeposit?.()}
          />
        </View>
      )}
      <View style={styles.action}>
        <Button
          icon="arrow-up-right-bold"
          buttonStyle="secondary"
          title={investCopy.actions.withdraw}
          isDisabled={!onWithdraw}
          onPress={() => onWithdraw?.()}
        />
      </View>
    </View>
  )
}

/**
 * What the account holds of an asset: its coin, its name over the units, and their worth, as the
 * web's Invest row shows it: a skeleton until the worth is known, a shimmer while it can still
 * climb, and "Not priced yet" for units with no price. With `onPress` it is the asset's row on
 * Investments: the holding's move today under the worth, and a chevron that opens the asset's page.
 */
export function Holding({
  line,
  hidden,
  onPress,
}: {
  line: EngineInvestLine
  hidden: boolean
  onPress?(): void
}) {
  const { color } = usePalette()
  const name = line.words?.name ?? line.symbol
  const worth = line.worth
    ? dollars(line.worth.atomic, line.worth.decimals)
    : line.unpriced
    ? investCopy.unpriced
    : undefined
  const units = hidden ? undefined : line.unitsText
  const direction = line.move?.direction
  const move =
    onPress && !hidden && line.move && (direction === "up" || direction === "down")
      ? { direction, text: fill(copy.rowMove[direction], { percent: line.move.percent }) }
      : undefined
  const spoken = [
    name,
    hidden ? balanceCopy.hiddenSpoken : units,
    hidden ? undefined : worth,
    move?.text,
  ]
  const label = spoken.filter(Boolean).join(", ")
  // As the web's row: busy while the worth is unknown or can still climb.
  const busy = !hidden && !line.unpriced && line.worth?.complete !== true
  const body = (
    <>
      <CoinIcon symbol={line.symbol} size={DISC} />
      <View style={styles.text}>
        <Text variant="label">{name}</Text>
        {units && (
          <Text variant="caption" tone="secondary">
            {units}
          </Text>
        )}
      </View>
      <View style={styles.worth}>
        <RowFigure text={worth} hidden={hidden} incomplete={line.worth?.complete === false} />
        {move && (
          <Text variant="captionMed" tone={move.direction === "up" ? "good" : "bad"}>
            {move.text}
          </Text>
        )}
      </View>
      {onPress && <Icon name="chevron-right" size={CHEVRON} color={color.textPrimary} />}
    </>
  )
  return onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy }}
      onPress={onPress}
      style={({ pressed }) => [styles.line, pressed && styles.pressed]}
    >
      {body}
    </Pressable>
  ) : (
    <View style={styles.line} accessible accessibilityLabel={label} accessibilityState={{ busy }}>
      {body}
    </View>
  )
}

/** The chart's spans, as the web's chart offers them, and the one it opens on. */
const TIMEFRAMES: readonly InvestTimeframe[] = ["1H", "1D", "1W", "1M", "1Y"]
const OPENS_ON: InvestTimeframe = "1D"

/** How often the chart is read again while it shows, as the page reads the prices. */
const CHART_REFRESH_MS = 60_000

/**
 * An asset's price, how it moved over the span the person picks, and its chart over that span. A
 * finger on the chart shows the price under it, and when, in place of the live price and the move.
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
  const move = chart?.move
  const { symbol } = line
  return (
    <View style={styles.price}>
      <Text variant="caption" tone="secondary">
        {fill(assetCopy.price, { symbol })}
      </Text>
      {pointed ? (
        <Text variant="title">{pointed.price}</Text>
      ) : line.priceFailed ? (
        <Callout tone="warn" compact {...splitWords(assetCopy.priceFailed)} announce />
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
      ) : move ? (
        <Text
          variant="captionMed"
          tone={move.direction === "up" ? "good" : move.direction === "down" ? "bad" : "secondary"}
        >
          {fill(assetCopy.priceMove[move.direction], {
            percent: move.percent,
            range: assetCopy.range[move.range],
          })}
        </Text>
      ) : (
        // Holds the line, at the reader's text size, while a new span's move loads, so the chart
        // holds still.
        <Text
          variant="captionMed"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {" "}
        </Text>
      )}
      <View style={styles.chart}>
        {failure || (chart && "failed" in chart) ? (
          <Callout tone="warn" compact {...splitWords(assetCopy.chartFailed)} announce />
        ) : drawn ? (
          <PriceChart
            values={drawn.points.map((p) => Number(p.usd))}
            tone={drawn.direction}
            label={fill(assetCopy.chart, { symbol, timeframe })}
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

/**
 * What an asset is, from the profile's words, with its market figures under them once read, as the
 * web's About card shows them.
 */
function AssetFacts({ engine, line }: { engine: EngineClient; line: EngineInvestLine }) {
  const { value: market } = useEngineReply(engine, "investMarket", { id: line.id })
  const about = line.words?.about
  if (!about && !market) return null
  return (
    <View style={styles.section}>
      <Text variant="section" accessibilityRole="header">
        {fill(assetCopy.about, { name: line.words?.name ?? line.symbol })}
      </Text>
      {about && <Text tone="secondary">{about}</Text>}
      {market && (
        <Card>
          <DetailRows
            rows={[
              [assetCopy.market.marketCap, market.marketCap],
              [assetCopy.market.volume, market.volume24h],
              [assetCopy.market.fullyDiluted, market.fullyDiluted],
              [assetCopy.market.supply, market.totalSupply],
            ]}
          />
        </Card>
      )}
    </View>
  )
}

/** Paper's account mark and chevron, in points, as Accounts draws them. */
const DISC = 40
const CHEVRON = 16

const styles = StyleSheet.create({
  section: { gap: space[12] },
  actions: { flexDirection: "row", gap: space[16] },
  action: { flex: 1 },
  line: { flexDirection: "row", alignItems: "center", gap: space[8], padding: space[16] },
  pressed: { opacity: opacity.pressed },
  text: { flex: 1, gap: space[2], paddingHorizontal: space[8] },
  worth: { alignItems: "flex-end", gap: space[2] },
  price: { gap: space[4], padding: space[16] },
  chart: { marginVertical: space[12] },
})
