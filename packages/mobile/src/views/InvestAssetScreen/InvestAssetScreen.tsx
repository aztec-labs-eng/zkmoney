import type { EngineInvestLine, InvestTimeframe } from "@obsidion/mobile-engine/protocol"
import investCopy from "@obsidion/wallet-features/invest/InvestScreen/InvestScreen.copy"
import { useState } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import {
  Button,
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
import { fill } from "../../logic/fill/fill"
import { copy as balanceCopy } from "../BalanceHead/BalanceHead.copy"
import { copy as depositCopy } from "../DepositScreen/DepositScreen.copy"
import { copy } from "../InvestScreen/InvestScreen.copy"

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
 * account holds of it, its price, how the price moved today and its chart, its Deposit and
 * Withdraw, then what it is and its market figures. A delisted asset the account still holds shows
 * its holding and price alone.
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
      <View style={styles.actions}>
        {line.deposit && (
          <View style={styles.action}>
            <Button
              icon="arrow-down-left-bold"
              title={investCopy.actions.deposit}
              onPress={onDeposit}
            />
          </View>
        )}
        {line.withdraw && (
          <View style={styles.action}>
            <Button
              icon="arrow-up-right-bold"
              buttonStyle="secondary"
              title={investCopy.actions.withdraw}
              onPress={onWithdraw}
            />
          </View>
        )}
      </View>
      {!line.delisted && <AssetFacts engine={engine} line={line} />}
    </>
  )
}

/**
 * What the account holds of an asset: its coin, its name over the units, and their worth, as the
 * web's Invest card shows it: a skeleton until the units are read, and "Not priced yet" for units
 * with no price. With `onPress` it is the asset's row on Investments: the price's move today under
 * the worth, and a chevron that says it opens the asset's page.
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
  const worth =
    line.units === undefined
      ? undefined
      : line.value
      ? dollars(line.value.atomic, line.value.decimals)
      : BigInt(line.units) === 0n
      ? dollars("0", 2)
      : copy.unpriced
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
        {hidden ? (
          <Text variant="label">{copy.hidden}</Text>
        ) : worth ? (
          <Text variant="label">{worth}</Text>
        ) : (
          <Shimmer style={skeleton.amount}>
            <SkeletonBlock {...skeleton.amount} />
          </Shimmer>
        )}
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
      onPress={onPress}
      style={({ pressed }) => [styles.line, pressed && styles.pressed]}
    >
      {body}
    </Pressable>
  ) : (
    <View style={styles.line} accessible accessibilityLabel={label}>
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

/** Paper's account mark and chevron, in points, as Accounts draws them. */
const DISC = 40
const CHEVRON = 16

const styles = StyleSheet.create({
  section: { gap: space[12] },
  actions: { flexDirection: "row", gap: space[16] },
  action: { flex: 1 },
  line: { flexDirection: "row", alignItems: "center", gap: space[16], padding: space[16] },
  pressed: { opacity: opacity.pressed },
  text: { flex: 1, gap: space[2] },
  worth: { alignItems: "flex-end", gap: space[2] },
  price: { gap: space[4], padding: space[16] },
  chart: { marginVertical: space[12] },
})
