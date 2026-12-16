import { useNavigate } from "react-router-dom"
import {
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
import { investTotal, type InvestLineFigures } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  investOpen,
  useDayChanges,
  useInvest,
} from "@obsidion/wallet-features/flows/invest/useInvest"
import { selectDayMove } from "@obsidion/wallet-features/flows/invest/investView"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import { assetFigure, usdAtomicFloor } from "@obsidion/wallet-features/format"
import { useSession } from "../../../session/session"
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { CoinIcon } from "../../parts/CoinIcon/CoinIcon"
import { HIDDEN_BALANCE, splitCents } from "../../parts/format"
import { INVEST_PATH } from "../../shell/navPaths"
import { InvestSheets, useInvestActions } from "../InvestSheets/InvestSheets"
import { WorthAndMove } from "../WorthAndMove/WorthAndMove"
import copy from "@obsidion/wallet-features/invest/InvestScreen/InvestScreen.copy"
import styles from "./InvestScreen.module.css"

/** What Investments has yet to carry, after the assets held: stocks, then commodities. */
const COMING: readonly StackMark[] = [{ icon: "building-line" }, { icon: "gold-bars" }]

/**
 * Investments: what the investing assets are worth together with their Deposit and Withdraw, a
 * row per asset that opens its page, and what is coming. With no asset, it shows what Investments
 * will do, with no way in.
 */
export function InvestScreen({
  openMigrationDialog,
}: {
  /** Opens the upgrade dialog, for an account that must upgrade before it deposits. */
  openMigrationDialog: () => void
}) {
  const navigate = useNavigate()
  const session = useSession()
  const { database, device, page } = session
  const hidden = useStore(device, (s) => s.hideBalances)
  const invest = useInvest(session)
  const changes = useDayChanges(page, invest.lines)
  const actions = useInvestActions(openMigrationDialog)
  const symbolOf = ({ asset }: InvestLineFigures) => assetSymbol(page.config.investCopy, asset.id)
  const nameOf = (line: InvestLineFigures) =>
    page.config.investCopy[line.asset.id]?.name ?? symbolOf(line)

  if (!investOpen(page.config.invest, invest))
    return (
      <div className={styles.page} data-testid="invest">
        <PageHeader title={copy.title} />
        <ComingSoonCard icon="coins-line" title={copy.comingSoon} body={copy.body} />
      </div>
    )
  const total = investTotal(invest)
  const figure = hidden
    ? { amount: HIDDEN_BALANCE }
    : total === undefined
    ? undefined
    : splitCents(usdAtomicFloor(total))
  // With several assets, the total's actions open the first that takes each.
  const onDeposit = actions.deposit(invest.lines.find((line) => !line.delisted))
  const onWithdraw = actions.withdraw(invest.lines.find((line) => line.units))
  const heroActions: HomeQuickAction[] = [
    ...(onDeposit
      ? [{ title: copy.actions.deposit, icon: "arrow-down-line", onClick: onDeposit }]
      : []),
    ...(onWithdraw
      ? [{ title: copy.actions.withdraw, icon: "arrow-right-up-line", onClick: onWithdraw }]
      : []),
  ]
  const held = invest.lines.filter((line) => (line.units ?? 0n) > 0n)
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
        <BalanceHeroCard
          amount={figure?.amount ?? ""}
          fraction={figure?.fraction}
          loading={figure === undefined}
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
                const { asset, units, value } = line
                const worth = value ?? (units === 0n ? 0n : undefined)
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
                      hidden ? (
                        HIDDEN_BALANCE
                      ) : worth === undefined ? (
                        units === undefined ? undefined : (
                          copy.unpriced
                        )
                      ) : (
                        <WorthAndMove
                          worth={usdAtomicFloor(worth)}
                          move={selectDayMove([line], [changes[index]!])}
                        />
                      )
                    }
                    valueBusy={units === undefined}
                    valueTestId={`invest-value-${asset.id}`}
                    onClick={() => navigate(`${INVEST_PATH}/${encodeURIComponent(asset.id)}`)}
                  />
                )
              })}
            </MenuList>
          )}
        </Section>
        <div className={styles.beta}>
          <ComingSoonCard
            icon="plus"
            art={
              <MarkStack
                label={copy.beta.marks}
                marks={[
                  ...held.map((line) => ({
                    art: <CoinIcon token={{ symbol: symbolOf(line) }} size={64} />,
                  })),
                  ...COMING,
                ]}
              />
            }
            title={copy.beta.title}
            body={copy.beta.body}
            action={
              <div className={styles.join}>
                <PrimaryGradientButton title={copy.beta.join} testId="invest-join-beta" />
              </div>
            }
          />
        </div>
      </div>
      <InvestSheets sheets={actions.sheets} onClose={actions.close} />
    </>
  )
}
