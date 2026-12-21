import type { EngineInvest, EngineInvestLine } from "@obsidion/mobile-engine/protocol"
import investCopy from "@obsidion/wallet-features/invest/InvestScreen/InvestScreen.copy"
import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import {
  ActivityRowSkeleton,
  Button,
  Card,
  Divider,
  EmptyState,
  space,
  Text,
} from "@obsidion/mobile-ds"
import { investFigure } from "../../logic/invest/invest"
import { BalanceHead, type BalancePage, type BalancePager } from "../BalanceHead/BalanceHead"
import { Holding } from "../InvestAssetScreen/InvestAssetScreen"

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
}

/** Investments' head: what the account's investing assets are worth together. */
export function investHead(invest: EngineInvest | undefined): BalancePage {
  return {
    label: investCopy.title,
    spoken: investCopy.title,
    figure: investFigure(invest),
    note: invest?.lines.length ? (
      <Text variant="caption" tone="secondary">
        {investCopy.caption}
      </Text>
    ) : undefined,
  }
}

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
}: Props) {
  const lines = invest?.lines ?? []
  // With several assets, the total's actions open the first that takes each, as the web's do.
  const depositing = lines.find((line) => line.deposit)
  const withdrawing = lines.find((line) => line.withdraw)
  return (
    <>
      <BalanceHead hidden={hidden} onHide={onHide} pager={pager}>
        {(depositing || withdrawing) && (
          <View style={styles.actions}>
            {depositing && (
              <View style={styles.action}>
                <Button
                  icon="arrow-down-left-bold"
                  title={investCopy.actions.deposit}
                  onPress={() => onDeposit(depositing)}
                />
              </View>
            )}
            {withdrawing && (
              <View style={styles.action}>
                <Button
                  icon="arrow-up-right-bold"
                  buttonStyle="secondary"
                  title={investCopy.actions.withdraw}
                  onPress={() => onWithdraw(withdrawing)}
                />
              </View>
            )}
          </View>
        )}
      </BalanceHead>
      {notice}
      {invest && !invest.available ? (
        <Card>
          <EmptyState icon="coins" title={investCopy.comingSoon} body={investCopy.body} />
        </Card>
      ) : (
        <>
          <View style={styles.section}>
            <Text variant="section" accessibilityRole="header">
              {investCopy.assets}
            </Text>
            {lines.length ? (
              <Card>
                {lines.map((line, index) => (
                  <View key={line.id}>
                    {index > 0 && <Divider />}
                    <Holding line={line} hidden={hidden} onPress={() => onOpen(line)} />
                  </View>
                ))}
              </Card>
            ) : invest?.failed ? (
              <Text tone="secondary" accessibilityRole="alert">
                {investCopy.failed}
              </Text>
            ) : (
              <Card>
                <ActivityRowSkeleton rows={1} />
              </Card>
            )}
          </View>
          {/* ponytail: no mark stack and no waitlist button; the web shows the button only with a mailing list. */}
          <Card>
            <EmptyState
              icon="plus"
              title={investCopy.moreSoon.title}
              body={investCopy.moreSoon.body}
            />
          </Card>
        </>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  section: { gap: space[12] },
  actions: { flexDirection: "row", gap: space[16] },
  action: { flex: 1 },
})
