import { useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import {
  ActivityFeedSkeleton,
  BalanceHeroCard,
  ComingSoonPill,
  MenuList,
  MenuListRow,
  PageHeader,
  PrimaryGradientButton,
  RatePill,
  SectionHeader,
  Shimmer,
  SkeletonBlock,
  VaultCard,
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
import { SAVINGS_CALCULATOR_PATH } from "../../savings/EarningsCalculatorScreen/EarningsCalculatorScreen"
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
  type HoldingRowView,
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

/** Digits that tick past the cents: four small decimals in all, as the frame draws them. */
const TICKING_DIGITS = 2

type Sheet = SavingsDirection | { vault: string } | { move: SavingsDirection; holdingId: string }

/** A dollar figure split at its cents, as the hero sets them. */
const splitCents = (text: string) => {
  const dot = text.lastIndexOf(".")
  return dot < 0 ? { amount: text } : { amount: text.slice(0, dot), fraction: text.slice(dot) }
}

/** The Savings account: its worth, its actions, each vault, its moves, and the calculator. */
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
  const figure = (() => {
    if (hidden) return { amount: HIDDEN_BALANCE }
    if (value === undefined) return { amount: "" }
    if (!estimate.ticking || held) return splitCents(usdAtomicFloor(value))
    const { whole, ticking } = splitTicking(value, TICKING_DIGITS)
    const { amount, fraction } = splitCents(whole)
    return { amount, fraction: `${fraction ?? ""}${ticking}` }
  })()
  return (
    <BalanceHeroCard
      {...figure}
      loading={!hidden && value === undefined}
      amountTestId="savings-balance"
      caption={copy.total}
      actions={actions}
    >
      {children}
    </BalanceHeroCard>
  )
}

/** A vault's card: its worth, and what it has earned or that it holds nothing. */
function SavingsVaultCard({
  row,
  hidden,
  onOpen,
}: {
  row: HoldingRowView
  hidden: boolean
  onOpen: () => void
}) {
  const face = holdingFace(row)
  const empty = !row.held && (row.value ?? 0n) === 0n
  const note = hidden
    ? undefined
    : empty
    ? copy.empty
    : row.earned !== undefined && row.earned > 0n
    ? fmt(copy.earnedSoFar, { amount: usdAtomicFloor(row.earned) })
    : undefined
  return (
    <VaultCard
      icon={<CoinIcon token={{ icon: face.icon }} size={COIN} />}
      title={face.title}
      badge={row.isNew ? <ComingSoonPill size="sm" label={copy.new} /> : undefined}
      subtitle={face.subtitle}
      rate={face.rate && <RatePill size="sm" label={face.rate} />}
      value={
        hidden
          ? HIDDEN_BALANCE
          : row.value === undefined
          ? copy.unvalued
          : usdAtomicFloor(row.value)
      }
      note={note}
      noteTone={empty ? "muted" : "positive"}
      ariaLabel={fmt(copy.openVault, { name: face.title })}
      testId="savings-vault"
      onClick={onOpen}
    />
  )
}

function Savings() {
  const navigate = useNavigate()
  const session = useSession()
  const guard = useActionGuard(session, session.page.demo.active())
  const { database, device, page, vaultSwapTargets } = session
  const hidden = useStore(device, (s) => s.hideBalances)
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
  // A move in needs a vault the profile still lists; with none, only a move out can go.
  const canAdd = savingsOffered && (savings.lines.length === 0 || moveInLine(savings) !== undefined)
  const held = savings.lines.some((l) => (l.shares ?? 0n) > 0n)
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const openMove = (direction: SavingsDirection) => guard("savings", () => setSheet(direction))
  const openVaultMove = (move: SavingsDirection, holdingId: string) =>
    guard("savings", () => setSheet({ move, holdingId }))

  const actions: HomeQuickAction[] = [
    ...(canAdd
      ? [{ title: copy.actions.add, icon: "arrow-down-line", onClick: () => openMove("in") }]
      : []),
    ...(held
      ? [
          {
            title: vaultSwappable ? copy.actions.moveFunds : copy.actions.moveOut,
            icon: "arrow-left-right-fill",
            onClick: () => openMove("out"),
          },
        ]
      : []),
  ]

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
          <SectionHeader title={copy.vaults} />
          <div className={styles.vaults}>
            {rows.length > 0
              ? rows.map((row) => (
                  <SavingsVaultCard
                    key={row.id}
                    row={row}
                    hidden={hidden}
                    onOpen={() => setSheet({ vault: row.id })}
                  />
                ))
              : savingsOffered && (
                  <Shimmer active>
                    <SkeletonBlock width="100%" height={178} radius={16} />
                  </Shimmer>
                )}
          </div>
        </section>
        <section className={styles.section}>
          <SectionHeader
            title={copy.activity}
            action={
              hydrated && items.length > 0
                ? {
                    label: copy.viewAll,
                    style: "link",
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
              {canAdd && (
                <PrimaryGradientButton title={copy.addToSavings} onClick={() => openMove("in")} />
              )}
            </div>
          ) : (
            <div className={styles.rows}>
              {items.slice(0, PREVIEW_ROWS).map((item) => (
                <SavingsFeedEntry key={item.id} item={item} vaults={vaultNames} unsigned />
              ))}
            </div>
          )}
        </section>
        <div className={styles.calculator}>
          <MenuList ariaLabel={copy.calculator.title}>
            <MenuListRow
              icon="line-chart-line"
              title={copy.calculator.title}
              subtitle={copy.calculator.subtitle}
              onClick={() => navigate(SAVINGS_CALCULATOR_PATH)}
            />
          </MenuList>
        </div>
      </div>
      {(sheet === "in" || sheet === "out") && (
        <MoveFundsSheet direction={sheet} onClose={() => setSheet(null)} />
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
    </>
  )
}
