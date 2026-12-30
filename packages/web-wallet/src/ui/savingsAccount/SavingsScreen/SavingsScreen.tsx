import { useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import {
  ActivityFeedSkeleton,
  BalanceHeroCard,
  ComingSoonPill,
  MenuList,
  MenuListRow,
  PageHeader,
  RatePill,
  Section,
  SectionHeader,
  Shimmer,
  SkeletonBlock,
  VaultCard,
  type HomeQuickAction,
  RowGroup,
} from "@obsidion/web-ds"
import type { MoveDirection } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { ModalSteps } from "../../parts/Modal"
import flowStyles from "../../parts/flow/flow.module.css"
import { settleStep, useStepDir } from "../../parts/flow/useFlowSteps"
import vaultCopy from "@obsidion/wallet-features/savings/VaultDetails/VaultDetails.copy"
import type { HoldingWords } from "../../../config/env"
import { MovedAccountLine } from "../../identity/MovedAccountLine/MovedAccountLine"
import { UpgradeBanner } from "../../migration/UpgradeIntro"
import { useAccountTotals } from "../../portfolio/accountTotals"
import { SAVINGS_CALCULATOR_PATH } from "../EarningsCalculatorScreen/EarningsCalculatorScreen"
import { COIN, holdingFace, holdingWorth } from "../../savings/HoldingLineRow/HoldingLineRow"
import type { FigureState, FigureSync } from "@obsidion/wallet-features/balanceFigure"
import { holdingSync } from "@obsidion/wallet-features/flows/savings/holdingSync"
import { MoveFundsSheet } from "../../savings/MoveFundsSheet/MoveFundsSheet"
import {
  moveInLine,
  moveLine,
  selectHoldingRows,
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
import { CoinIcon } from "../../parts/CoinIcon/CoinIcon"
import { HIDDEN_BALANCE, splitCents, usdAtomicFloor } from "../../parts/format"
import { ACTIVITY_PATH } from "../../shell/navPaths"
import { fmt } from "../../../lib/fmt"
import copy from "./SavingsScreen.copy"
import styles from "./SavingsScreen.module.css"
import { usePhoneLayout } from "../../parts/usePhoneLayout"

/** Rows the activity section shows before its "View all". */
const PREVIEW_ROWS = 3

/** Digits that tick past the cents: four small decimals in all, as the frame draws them. */
const TICKING_DIGITS = 2

type Sheet = MoveDirection | { vault: string } | { move: MoveDirection; holdingId: string }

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
  state,
  hidden,
  actions,
  children,
}: {
  savings: SavingsLine
  arriving: bigint
  held: boolean
  heldValue: bigint | undefined
  /** How far the figure can be trusted, as Savings' total says. */
  state: FigureState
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
    if (value === undefined || state === "unknown") return { amount: "" }
    if (!estimate.ticking || held) return splitCents(usdAtomicFloor(value))
    const { whole, ticking } = splitTicking(value, TICKING_DIGITS)
    const { amount, fraction } = splitCents(whole)
    return { amount, fraction: `${fraction ?? ""}${ticking}` }
  })()
  return (
    <BalanceHeroCard
      {...figure}
      loading={!hidden && state === "unknown"}
      busy={!hidden && state === "provisional"}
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
  sync,
  onOpen,
}: {
  row: HoldingRowView<HoldingWords>
  hidden: boolean
  sync: FigureSync
  onOpen: () => void
}) {
  const face = holdingFace(row)
  const worth = holdingWorth(row, hidden, sync, copy.unvalued)
  const empty = !row.held && (row.value ?? 0n) === 0n
  const note =
    hidden || worth.value === undefined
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
      value={worth.value}
      valueBusy={worth.busy}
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
  const guard = useScreenFlow(
    {
      state: useActionState(session, session.page.demo.active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  const { database, device, page, vaultSwapTargets } = session
  const hidden = useStore(device, (s) => s.hideBalances)
  const balance = useStore(session.balances.view)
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
  // A move in needs a vault the profile still lists; with none, only a move out can go. Neither goes
  // through a vault the executor cannot move.
  const canAdd = savingsOffered && (savings.lines.length === 0 || moveInLine(savings) !== undefined)
  const canMoveOut = savings.lines.length === 0 || moveLine(savings, "out") !== undefined
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const phone = usePhoneLayout()
  const openMove = (direction: MoveDirection) => guard("savings", () => setSheet(direction))
  const openVaultMove = (move: MoveDirection, holdingId: string) =>
    guard("savings", () => setSheet({ move, holdingId }))
  // A vault's details and the move it opens are steps of one sheet.
  const vaultSheet = sheet !== null && typeof sheet === "object" ? sheet : null
  const vaultDir = useStepDir(
    vaultSheet ? ("vault" in vaultSheet ? "vault" : "move") : "",
    vaultSheet && "move" in vaultSheet ? 1 : 0,
  )

  const actions: HomeQuickAction[] = [
    ...(canAdd
      ? [
          {
            title: copy.actions.add,
            icon: phone ? "arrow-down-left-bold" : "arrow-down-left",
            onClick: () => openMove("in"),
          },
        ]
      : []),
    // Shown and enabled with nothing held too, as Wallet's Withdraw at a zero balance: its sheet
    // opens with nothing available, and Review stays off.
    ...(canMoveOut
      ? [
          {
            title: vaultSwappable ? copy.actions.moveFunds : copy.actions.moveOut,
            icon: phone ? "arrow-up-right-bold" : "arrow-up-right",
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
          heldValue={totals.savings.value}
          state={totals.savings.state}
          hidden={hidden}
          actions={actions}
        >
          <UpgradeBanner />
          <MovedAccountLine />
        </SavingsHero>
        <Section
          data-testid="savings-holdings"
          data-hydrated={savings.hydrated || undefined}
          aria-busy={!savings.hydrated}
        >
          <SectionHeader title={copy.vaults} />
          <div className={styles.vaults}>
            {rows.length > 0
              ? rows.map((row) => (
                  <SavingsVaultCard
                    key={row.id}
                    row={row}
                    hidden={hidden}
                    sync={holdingSync(savings, row.id, balance)}
                    onOpen={() => setSheet({ vault: row.id })}
                  />
                ))
              : !savings.hydrated &&
                Array.from({ length: Math.max(1, savings.lines.length) }, (_, index) => (
                  <Shimmer key={index} active>
                    <VaultCard
                      icon={<SkeletonBlock width={COIN} height={COIN} radius={COIN / 2} />}
                      title={<SkeletonBlock width={56} height={19} />}
                      subtitle={<SkeletonBlock width={140} height={17} />}
                      value={<SkeletonBlock width={140} height={38} />}
                    />
                  </Shimmer>
                ))}
          </div>
        </Section>
        {(!hydrated || items.length > 0) && (
          <Section>
            <SectionHeader
              title={copy.activity}
              action={
                hydrated
                  ? {
                      label: copy.viewAll,
                      onClick: () => navigate(`${ACTIVITY_PATH}?account=savings`),
                    }
                  : undefined
              }
            />
            {!hydrated ? (
              <ActivityFeedSkeleton rows={PREVIEW_ROWS} label={false} />
            ) : (
              <RowGroup>
                {items.slice(0, PREVIEW_ROWS).map((item) => (
                  <SavingsFeedEntry key={item.id} item={item} vaults={vaultNames} unsigned />
                ))}
              </RowGroup>
            )}
          </Section>
        )}
        <div className={styles.calculator}>
          <MenuList ariaLabel={copy.calculator.title}>
            <MenuListRow
              icon="chart-line-up"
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
      {vaultSheet && (
        <ModalSteps
          label={vaultCopy.title}
          className={flowStyles.stepped}
          dir={vaultDir}
          animateHeight
          onAnimationEnd={settleStep}
        >
          {"vault" in vaultSheet ? (
            <VaultDetails
              holdingId={vaultSheet.vault}
              vaultSwapping={feed.arriving.vaultSwapping}
              onAdd={() => openVaultMove("in", vaultSheet.vault)}
              onMoveOut={() => openVaultMove("out", vaultSheet.vault)}
              onClose={() => setSheet(null)}
            />
          ) : (
            <MoveFundsSheet
              direction={vaultSheet.move}
              holdingId={vaultSheet.holdingId}
              onBack={() => setSheet({ vault: vaultSheet.holdingId })}
              onClose={() => setSheet(null)}
            />
          )}
        </ModalSteps>
      )}
    </>
  )
}
