import { useEffect, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import {
  ActivityFeedSkeleton,
  BalanceHeroCard,
  ComingSoonPill,
  MenuList,
  MenuListRow,
  PageHeader,
  PrimaryGradientButton,
  SectionHeader,
  Shimmer,
  SkeletonBlock,
  type HomeQuickAction,
} from "@obsidion/web-ds"
import type { SavingsDirection } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useActionGuard } from "@obsidion/wallet-features/flows/useActionGate"
import { backupPasskeySettingsEnabled } from "../../../config/features"
import { BackupNudge } from "../../backupPasskey/BackupNudge/BackupNudge"
import { RotationApprovalLine } from "../../backupPasskey/RotationApprovalLine"
import { MovedAccountLine } from "../../identity/MovedAccountLine/MovedAccountLine"
import { UpgradeBanner } from "../../migration/UpgradeIntro"
import { useAccountTotals } from "../../portfolio/accountTotals"
import { EarningsCalculatorSheet, apyPercent } from "../../savings/EarningsCalculator"
import { COIN, holdingFace } from "../../savings/HoldingLineRow/HoldingLineRow"
import { MoveFundsSheet } from "../../savings/MoveFundsSheet/MoveFundsSheet"
import { SavingsArt } from "../../savings/SavingsArt"
import {
  earnedInputsNote,
  moveInLine,
  savingsTotal,
  selectEarnedPending,
  selectHoldingRows,
  selectSavingsRate,
  selectVaultSwappable,
  type SavingsLine,
} from "@obsidion/front-core"
import { splitTicking } from "@obsidion/wallet-features/savings/tickingFigure"
import { useSavingsEstimate } from "@obsidion/wallet-features/flows/savings/useSavingsEstimate"
import { useSavings, useSavingsAvailable } from "@obsidion/wallet-features/flows/savings/useSavings"
import { VaultDetails } from "../../savings/VaultDetails/VaultDetails"
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { useSession } from "../../../session/session"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { SavingsFeedEntry } from "../../../ui/activity/ActivityFeedEntry/ActivityFeedEntry"
import { useVaultFaces } from "../../savings/vaultFaces"
import { CoinIcon } from "../../../ui/CoinIcon/CoinIcon"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../../ui/format"
import { ACTIVITY_PATH } from "../../../ui/navPaths"
import { fmt } from "../../../lib/fmt"
import copy from "./SavingsScreen.copy"
import styles from "./SavingsScreen.module.css"

/** Rows the activity section shows before its "View all". */
const PREVIEW_ROWS = 3

type Sheet =
  | SavingsDirection
  | { vault: string }
  | { move: SavingsDirection; holdingId: string }
  | { amount: string }
  | "calculator"

/** A dollar figure split at its cents, as the hero sets them. */
const splitCents = (text: string) => {
  const dot = text.lastIndexOf(".")
  return dot < 0 ? { amount: text } : { amount: text.slice(0, dot), fraction: text.slice(dot) }
}

/** The Savings account: its worth and rate, its actions, each position, and its moves. */
export function SavingsScreen() {
  return (
    <ActivityDetailHost>
      <Savings />
    </ActivityDetailHost>
  )
}

/**
 * The hero, carried to now at the lines' rates with its small digits ticking; the tick re-renders
 * only this. A held upgrade shows what it will land, still.
 */
function SavingsHero({
  savings,
  arriving,
  held,
  heldValue,
  hidden,
  actions,
  children,
}: {
  savings: SavingsLine
  arriving: bigint
  held: boolean
  heldValue: bigint | undefined
  hidden: boolean
  actions: HomeQuickAction[]
  children: ReactNode
}) {
  const estimate = useSavingsEstimate(useSession(), savings, !hidden && !held)
  const value = held
    ? heldValue
    : estimate.value === undefined
    ? undefined
    : estimate.value + arriving
  const apy = selectSavingsRate(savings, useActivityHost().feed.arriving.savingsInto)
  const { earned } = estimate
  const calculating =
    estimate.value !== undefined && earned === undefined && selectEarnedPending(savings)
  // Nothing in the slot: the console says why, with every input, once per change.
  const unexplained =
    !hidden && earned === undefined && !calculating
      ? `${earnedInputsNote(savings)}; estimate=${estimate.value ?? "none"}`
      : undefined
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useEffect(() => {
    if (unexplained !== undefined) console.info(`[savings] earnings hidden: ${unexplained}`)
  }, [unexplained])

  const figure = (() => {
    if (hidden) return { amount: HIDDEN_BALANCE }
    if (value === undefined) return { amount: "" }
    if (!estimate.ticking || held) return splitCents(usdAtomicFloor(value))
    const { whole, ticking } = splitTicking(value)
    const { amount, fraction } = splitCents(whole)
    return { amount, fraction: `${fraction ?? ""}${ticking}` }
  })()
  const parts = [
    apy === undefined ? copy.noRate : fmt(copy.earning, { apy: apyPercent(apy) }),
    ...(hidden
      ? []
      : earned !== undefined && earned > 0n
      ? [fmt(copy.earned, { amount: usdAtomicFloor(earned) })]
      : calculating
      ? [copy.calculating]
      : []),
  ]

  return (
    <BalanceHeroCard
      {...figure}
      loading={!hidden && value === undefined}
      amountTestId="savings-balance"
      caption={<span title={copy.earnedTitle}>{parts.join(copy.separator)}</span>}
      captionTone={apy === undefined ? "default" : "positive"}
      actions={actions}
    >
      {children}
    </BalanceHeroCard>
  )
}

function Savings() {
  const navigate = useNavigate()
  const session = useSession()
  const guard = useActionGuard(session, session.page.demo.active())
  const { database, device, page, balances, vaultSwapTargets } = session
  const hidden = useStore(device, (s) => s.hideBalances)
  const balance = useStore(balances.view)
  const savings = useSavings(session)
  const savingsOffered = useSavingsAvailable(session)
  const { feed } = useActivityHost()
  const totals = useAccountTotals(feed)
  const { items, hydrated } = feed.savings
  const vaultNames = useVaultFaces()
  const vaultSwappable = useStore(vaultSwapTargets, (targets) =>
    selectVaultSwappable(savings, targets),
  )
  const rows = selectHoldingRows(savings, page.config.holdingCopy, feed.arriving.vaultSwapping)
  const apy = selectSavingsRate(savings, feed.arriving.savingsInto)
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const openMove = (direction: SavingsDirection, amount?: string) =>
    guard("savings", () =>
      setSheet(direction === "in" && amount !== undefined ? { amount } : direction),
    )
  const openVaultMove = (move: SavingsDirection, holdingId: string) =>
    guard("savings", () => setSheet({ move, holdingId }))

  const add: HomeQuickAction = {
    title: copy.actions.add,
    icon: "arrow-down-line",
    onClick: () => openMove("in"),
  }
  const moveOut: HomeQuickAction = {
    title: vaultSwappable ? copy.actions.moveFunds : copy.actions.moveOut,
    icon: "arrow-left-right-fill",
    onClick: () => openMove("out"),
  }
  const actions = [...(savingsOffered ? [add] : []), ...(savings.lines.length > 0 ? [moveOut] : [])]

  return (
    <>
      <div className={styles.page} data-testid="savings">
        <PageHeader
          title={copy.title}
          currency={copy.currency}
          hideBalance={{
            hidden,
            label: copy.toggleBalance,
            onToggle: () => void savePrefs(database, { hideBalances: String(!hidden) }),
          }}
        />
        <SavingsHero
          savings={savings}
          arriving={feed.arriving.savings}
          held={totals.savingsHeld}
          heldValue={totals.savings}
          hidden={hidden}
          actions={actions}
        >
          <UpgradeBanner />
          <BackupNudge />
          {!backupPasskeySettingsEnabled && <RotationApprovalLine />}
          <MovedAccountLine />
        </SavingsHero>
        <section
          className={styles.section}
          data-testid="savings-holdings"
          data-hydrated={rows.length > 0 || undefined}
          aria-busy={savingsOffered && rows.length === 0}
        >
          <SectionHeader title={copy.position} />
          <div className={styles.lists}>
            {rows.length > 0 ? (
              <MenuList ariaLabel={copy.position}>
                {rows.map((row) => {
                  const face = holdingFace(row)
                  const rateName = row.words?.rateName
                  const subtitle = [
                    row.exitOnly ? face.subtitle : rateName && row.symbol,
                    face.rate,
                  ]
                    .filter(Boolean)
                    .join(copy.separator)
                  return (
                    <MenuListRow
                      key={row.id}
                      leading={<CoinIcon token={{ icon: face.icon }} size={COIN} />}
                      title={rateName ?? face.title}
                      badge={row.isNew ? <ComingSoonPill size="sm" label={copy.new} /> : undefined}
                      subtitle={subtitle || undefined}
                      value={
                        hidden
                          ? HIDDEN_BALANCE
                          : row.value === undefined
                          ? copy.unvalued
                          : usdAtomicFloor(row.value)
                      }
                      onClick={() => setSheet({ vault: row.id })}
                    />
                  )
                })}
              </MenuList>
            ) : (
              savingsOffered && (
                <Shimmer active>
                  <SkeletonBlock width="100%" height={72} radius={16} />
                </Shimmer>
              )
            )}
            <MenuList ariaLabel={copy.calculator.title}>
              <MenuListRow
                icon="calculator"
                title={copy.calculator.title}
                subtitle={copy.calculator.subtitle}
                onClick={() => setSheet("calculator")}
              />
            </MenuList>
          </div>
        </section>
        <section className={styles.section}>
          <SectionHeader
            title={copy.activity}
            action={
              hydrated && items.length > 0
                ? {
                    label: copy.viewAll,
                    onClick: () => navigate(`${ACTIVITY_PATH}?account=savings`),
                  }
                : undefined
            }
          />
          {!hydrated ? (
            <ActivityFeedSkeleton rows={PREVIEW_ROWS} label={false} />
          ) : items.length === 0 ? (
            <div className={styles.cta}>
              <SavingsArt />
              {savingsOffered && (
                <PrimaryGradientButton title={copy.addToSavings} onClick={() => openMove("in")} />
              )}
            </div>
          ) : (
            <div className={styles.rows}>
              {items.slice(0, PREVIEW_ROWS).map((item) => (
                <SavingsFeedEntry key={item.id} item={item} vaults={vaultNames} />
              ))}
            </div>
          )}
        </section>
      </div>
      {(sheet === "in" || sheet === "out") && (
        <MoveFundsSheet direction={sheet} onClose={() => setSheet(null)} />
      )}
      {sheet !== null && typeof sheet === "object" && "amount" in sheet && (
        <MoveFundsSheet
          direction="in"
          initialAmount={sheet.amount}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet !== null && typeof sheet === "object" && "vault" in sheet && (
        <VaultDetails
          holdingId={sheet.vault}
          onAdd={() => openVaultMove("in", sheet.vault)}
          onMoveOut={() => openVaultMove("out", sheet.vault)}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet !== null && typeof sheet === "object" && "move" in sheet && (
        <MoveFundsSheet
          direction={sheet.move}
          holdingId={sheet.holdingId}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "calculator" && (
        <EarningsCalculatorSheet
          apy={apy ?? moveInLine(savings)?.price?.rate}
          balances={{
            savings: savingsTotal(savings),
            main: balance.known ? balance.main?.atomic ?? 0n : undefined,
          }}
          onMove={(amount) => (savingsOffered ? openMove("in", String(amount)) : setSheet(null))}
          onClose={() => setSheet(null)}
        />
      )}
    </>
  )
}
