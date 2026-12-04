/**
 * One refund batch of an upgrade: what left the old version. It refunds funds the old version
 * froze, so nothing here comes off the balance. The migration executor deposits it straight into
 * the new version's portal, with no tip and no deposit address, and that deposit is its arrival.
 */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { upgradeBatchStep, type UpgradeBatchItem } from "@obsidion/front-core"
import { upgradeStepLabel } from "@obsidion/wallet-features/migration/upgradeStep"
import copy from "@obsidion/wallet-features/migration/UpgradeBatchDetailModal.copy"
import { GradientText, Icon, type StatusBadgeStyle } from "@obsidion/web-ds"
import { formatUnits } from "viem"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { useSession } from "../../session/session"
import { l2TxUrl } from "../../lib/explorer"
import { Modal } from "../parts/Modal"
import { whenLabel } from "../parts/detailRows"
import { usdFigure } from "../parts/format"
import { DepositFact } from "../parts/DepositFact"
import { DepositHashFact } from "../parts/DepositHashFact"
import { DepositStatusValue } from "../parts/DepositStatusValue"

/** Where a batch stands before its deposit speaks for it. */
export function batchStatus(batch: UpgradeBatchItem): { label: string; badge: StatusBadgeStyle } {
  return { label: upgradeStepLabel(upgradeBatchStep(batch)), badge: "pending" }
}

export function UpgradeBatchDetailModal({
  batch,
  onBack,
  onClose,
}: {
  batch: UpgradeBatchItem
  onBack?: () => void
  onClose: () => void
}) {
  const { config, wallClock } = useSession().page
  const today = useStore(wallClock, localDay)
  const figure = (amount: string) => usdFigure(formatUnits(BigInt(amount), DEFAULT_DECIMALS))
  return (
    <Modal
      variant="create"
      label={copy.label}
      className="ww-sheet ww-sheet--detail"
      onBack={onBack}
      onClose={onClose}
    >
      <span className="ww-deposit__connect-icon ww-sheet__icon">
        <Icon name="wallet" size={32} color="#fff" />
      </span>
      <div className="ww-sheet__title">
        <GradientText size={32} weight={700}>
          {figure(batch.amount)}
        </GradientText>
        <small>{whenLabel(batch.startTime, today)}</small>
      </div>
      <div className="ww-sheet__facts">
        <DepositFact label={copy.status}>
          <DepositStatusValue {...batchStatus(batch)} />
        </DepositFact>
        {batch.tx && (
          <DepositHashFact
            label={copy.sentIn}
            hash={batch.tx}
            url={l2TxUrl(config.network, config.nodeUrl, batch.tx)}
          />
        )}
      </div>
    </Modal>
  )
}
