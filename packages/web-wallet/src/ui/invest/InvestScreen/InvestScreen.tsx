import { useNavigate } from "react-router-dom"
import {
  AztecMark,
  BalanceHeroCard,
  ComingSoonCard,
  MarkStack,
  MenuList,
  MenuListRow,
  PageHeader,
  PrimaryGradientButton,
  Section,
  SectionHeader,
  Shimmer,
  SkeletonBlock,
  TextLink,
  type HomeQuickAction,
  type StackMark,
} from "@obsidion/web-ds"
import type { ReactNode } from "react"
import { investTotal, type InvestLineFigures } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  investOpen,
  useDayChanges,
  useInvest,
} from "@obsidion/wallet-features/flows/invest/useInvest"
import { lineFigure, selectDayMove } from "@obsidion/wallet-features/flows/invest/investView"
import { selectFigure, tokensSync } from "@obsidion/wallet-features/balanceFigure"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import { assetFigure, usdAtomicFloor } from "@obsidion/wallet-features/format"
import { useAnalytics } from "../../../lib/analytics"
import { useSession } from "../../../session/session"
import { investMailingListLink } from "../mailingList"
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { CoinIcon } from "../../parts/CoinIcon/CoinIcon"
import { HIDDEN_BALANCE, splitCents } from "../../parts/format"
import { Opened, useOpened } from "../../parts/useScreenFlow"
import { INVEST_PATH } from "../../shell/navPaths"
import { useInvestNew } from "../useInvestNew"
import { InvestSheets, useInvestActions } from "../InvestSheets/InvestSheets"
import { WorthAndMove } from "../../parts/WorthAndMove/WorthAndMove"
import copy from "@obsidion/wallet-features/invest/InvestScreen/InvestScreen.copy"
import styles from "./InvestScreen.module.css"

/** Aztec, then what Investments has yet to carry: stocks, then commodities. */
const MORE_SOON: readonly StackMark[] = [
  { art: <AztecMark /> },
  { icon: "buildings" },
  { icon: "gold-bars" },
]

/**
 * Investments: what the investing assets are worth together with their Deposit and Withdraw, a
 * row per asset that opens its page, and what is coming. With no asset, it shows what Investments
 * will do, with no way in.
 */
export function InvestScreen({
  openMigrationDialog,
  activity,
}: {
  /** Opens the upgrade dialog, for an account that must upgrade before it deposits. */
  openMigrationDialog: () => void
  /** The assets' activity, which Activity draws. */
  activity?: ReactNode
}) {
  const navigate = useNavigate()
  const analytics = useAnalytics()
  const session = useSession()
  const { database, device, page } = session
  const hidden = useStore(device, (s) => s.hideBalances)
  const invest = useInvest(session)
  const balance = useStore(session.balances.view)
  const changes = useDayChanges(page, invest.lines)
  const actions = useInvestActions(openMigrationDialog)
  const symbolOf = ({ asset }: InvestLineFigures) => assetSymbol(page.config.investCopy, asset.id)
  const nameOf = (line: InvestLineFigures) =>
    page.config.investCopy[line.asset.id]?.name ?? symbolOf(line)
  const { seen } = useInvestNew(true)
  useOpened(() => analytics.fireEvent("invest_opened"))

  if (!investOpen(page.config.invest, invest))
    return (
      <div className={styles.page} data-testid="invest">
        <PageHeader title={copy.title} />
        <ComingSoonCard icon="chart-line-up" title={copy.comingSoon} body={copy.body} />
      </div>
    )
  const total = selectFigure(
    investTotal(invest),
    tokensSync(
      balance,
      invest.lines.map(({ asset }) => asset.l2Token),
    ),
  )
  const figure = hidden
    ? { amount: HIDDEN_BALANCE }
    : total.value === undefined
    ? undefined
    : splitCents(usdAtomicFloor(total.value))
  // With several assets, the total's actions open the first that takes each.
  const onDeposit = actions.deposit(invest.lines.find((line) => !line.delisted))
  const onWithdraw = actions.withdraw(invest.lines.find((line) => line.units))
  const heroActions: HomeQuickAction[] = [
    ...(onDeposit ? [{ title: copy.actions.deposit, icon: "arrow-down", onClick: onDeposit }] : []),
    ...(onWithdraw
      ? [{ title: copy.actions.withdraw, icon: "arrow-up-right", onClick: onWithdraw }]
      : []),
  ]
  return (
    <>
      <Opened fire={seen} />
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
        <BalanceHeroCard
          amount={figure?.amount ?? ""}
          fraction={figure?.fraction}
          loading={figure === undefined}
          busy={!hidden && total.state === "provisional"}
          amountTestId="invest-total"
          caption={copy.caption}
          actions={heroActions}
        />
        <Section>
          <SectionHeader title={copy.assets} />
          {invest.lines.length === 0 ? (
            invest.failed ? (
              <p className={styles.note} role="status" data-testid="invest-failed">
                {copy.failed}{" "}
                <TextLink testId="invest-retry" onClick={page.chain.spotAssets.refresh} inline>
                  {copy.retry}
                </TextLink>
              </p>
            ) : (
              <Shimmer active>
                <SkeletonBlock width="100%" height={72} radius={16} />
              </Shimmer>
            )
          ) : (
            <MenuList ariaLabel={copy.assets}>
              {invest.lines.map((line, index) => {
                const { asset } = line
                const sync = tokensSync(balance, [asset.l2Token])
                const units = selectFigure(line.units, sync).value
                const figure = lineFigure(line, hidden, sync)
                return (
                  <MenuListRow
                    key={asset.id}
                    testId={`invest-asset-${asset.id}`}
                    leading={<CoinIcon token={{ symbol: symbolOf(line) }} size={40} />}
                    title={nameOf(line)}
                    subtitle={
                      units === undefined
                        ? undefined
                        : hidden
                        ? symbolOf(line)
                        : assetFigure(units, asset.decimals, symbolOf(line))
                    }
                    value={
                      figure?.kind === "hidden" ? (
                        HIDDEN_BALANCE
                      ) : figure?.kind === "unpriced" ? (
                        copy.unpriced
                      ) : figure?.kind === "worth" ? (
                        <WorthAndMove
                          worth={usdAtomicFloor(figure.usd)}
                          move={selectDayMove([line], [changes[index]!])}
                        />
                      ) : undefined
                    }
                    valueBusy={figure === undefined || (figure.kind === "worth" && !figure.final)}
                    valueTestId={`invest-value-${asset.id}`}
                    onClick={() => navigate(`${INVEST_PATH}/${encodeURIComponent(asset.id)}`)}
                  />
                )
              })}
            </MenuList>
          )}
        </Section>
        {activity}
        <div className={styles.moreSoon}>
          <ComingSoonCard
            plain
            icon="plus"
            art={<MarkStack label={copy.moreSoon.marks} marks={MORE_SOON} />}
            title={copy.moreSoon.title}
            body={investMailingListLink ? copy.moreSoon.mailingList.body : copy.moreSoon.body}
            action={
              investMailingListLink && (
                <div className={styles.join}>
                  <PrimaryGradientButton
                    title={copy.moreSoon.mailingList.join}
                    href={investMailingListLink}
                    testId="invest-mailing-list"
                  />
                </div>
              )
            }
          />
        </div>
      </div>
      <InvestSheets sheets={actions.sheets} onClose={actions.close} />
    </>
  )
}
