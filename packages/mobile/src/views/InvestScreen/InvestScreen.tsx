import type { EngineInvest, EngineInvestLine } from "@obsidion/mobile-engine/protocol"
import investCopy from "@obsidion/wallet-features/invest/InvestScreen/InvestScreen.copy"
import { useState, type ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import {
  ActivityRowSkeleton,
  AztecMark,
  Callout,
  Card,
  CrossFade,
  Divider,
  EmptyState,
  MarkStack,
  space,
  Text,
  type StackMark,
} from "@obsidion/mobile-ds"
import { investNoTotal } from "../../logic/invest/invest"
import { BalanceHead, type BalancePage, type BalancePager } from "../BalanceHead/BalanceHead"
import { tryAgain } from "../FailureMessage/FailureMessage.copy"
import { Holding, InvestButtons } from "../InvestAssetScreen/InvestAssetScreen"
import { copy } from "./InvestScreen.copy"

interface Props {
  /** Absent until the page reads Invest: the page draws as skeletons. */
  invest?: EngineInvest
  /** The figures show as dots, as the web wallet's eye hides them. */
  hidden: boolean
  onHide(hidden: boolean): void
  /** A payment's notice, under the head. */
  notice?: ReactNode
  /** The tab bar's tabs, as dots under the figure. */
  pager: BalancePager
  /** Opens an asset's page. */
  onOpen(line: EngineInvestLine): void
  /** Opens what the line's Deposit opens. */
  onDeposit(line: EngineInvestLine): void
  /** Opens the withdraw sheet of an asset the account holds some of. */
  onWithdraw(line: EngineInvestLine): void
  /** The tab is on screen: a hidden one keeps its page, whose failure isn't read out. */
  open: boolean
  /** Reads the assets again, once their read failed. Settles when the read ends. */
  onReadAgain(): Promise<unknown>
}

/** Investments' head: what the account's investing assets are worth together. */
export function investHead(invest: EngineInvest | undefined): BalancePage {
  const noTotal = investNoTotal(invest)
  return {
    label: investCopy.title,
    spoken: investCopy.title,
    figure: invest?.total,
    noFigure: noTotal && copy.noTotal[noTotal],
    note: invest?.lines.length ? (
      <Text variant="caption" tone="secondary">
        {investCopy.caption}
      </Text>
    ) : undefined,
  }
}

/** What More coming soon shows: Aztec, then stocks and commodities, as the web's. */
const MORE_SOON: readonly StackMark[] = [
  { art: <AztecMark /> },
  { icon: "buildings" },
  { icon: "gold-bars" },
]

/**
 * Investments' tab, after Paper's Investments with Assets, as the web's: what the investing assets
 * are worth together with their Deposit and Withdraw, a row per asset that opens its page, and
 * what is coming. Until the page has an asset to show, it says Investments are coming.
 */
export function InvestScreen({
  invest,
  hidden,
  onHide,
  notice,
  pager,
  onOpen,
  onDeposit,
  onWithdraw,
  open,
  onReadAgain,
}: Props) {
  const lines = invest?.lines ?? []
  // With several assets, the total's actions open the first that takes each, as the web's do.
  const depositing = lines.find((line) => line.deposit)
  const withdrawing = lines.find((line) => line.withdraw)
  const coming = invest && !invest.open
  const [reading, setReading] = useState(false)
  const readAgain = async () => {
    setReading(true)
    await onReadAgain()
    setReading(false)
  }
  return (
    <>
      <BalanceHead hidden={hidden} onHide={onHide} pager={pager}>
        {!coming && (
          <InvestButtons
            deposit={!lines.length || lines.some((line) => !line.delisted)}
            onDeposit={depositing && (() => onDeposit(depositing))}
            onWithdraw={withdrawing && (() => onWithdraw(withdrawing))}
          />
        )}
      </BalanceHead>
      {notice}
      {coming ? (
        <Card>
          <EmptyState icon="coins" title={investCopy.comingSoon} body={investCopy.body} />
        </Card>
      ) : (
        <>
          <View style={styles.section}>
            <Text variant="section" accessibilityRole="header">
              {investCopy.assets}
            </Text>
            {invest?.failed && !lines.length && !reading ? (
              <Callout
                {...copy.failed}
                announce={open}
                actions={[{ title: tryAgain, onPress: () => void readAgain() }]}
              />
            ) : (
              <CrossFade
                ready={lines.length > 0}
                placeholder={
                  <Card>
                    <ActivityRowSkeleton rows={1} />
                  </Card>
                }
              >
                <Card>
                  {lines.map((line, index) => (
                    <View key={line.id}>
                      {index > 0 && <Divider />}
                      <Holding line={line} hidden={hidden} onPress={() => onOpen(line)} />
                    </View>
                  ))}
                </Card>
              </CrossFade>
            )}
          </View>
          {/* By design, without the Join waitlist button and mailing-list line the web can show.
              The View keeps EmptyState, which fills its container, at its own height. */}
          <View>
            <EmptyState
              art={<MarkStack marks={MORE_SOON} label={investCopy.moreSoon.marks} />}
              title={investCopy.moreSoon.title}
              body={investCopy.moreSoon.body}
            />
          </View>
        </>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  section: { gap: space[12] },
})
