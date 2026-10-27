import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { formatUnits, type Address } from "viem"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { GradientText, Icon, TopNavIconButton } from "@obsidion/web-ds"
import { fireEvent } from "../../lib/analytics"
import { shortL1Addr, tokenAmount } from "../../ui/format"
import { Modal } from "../../ui/Modal"
import { useActionGuard } from "../actionGate"
import { WithdrawToWalletModal } from "./WithdrawToWalletModal"
import {
  ETHERFI_ASSETS_COPY,
  ETHERFI_CONTACT_NAME,
  ETHERFI_RECEIVE_ASSETS,
  useEtherfiAvailable,
  useSavedEtherfiAddress,
} from "./etherfi"
import {
  CARD_TOP_UP_PRESETS,
  lastTopUpAsset,
  saveTopUpReminder,
  topUpReminderDue,
  topUpStatus,
  useTopUpReminder,
  type TopUpReminderEvery,
} from "./cardTopUp"
import { useWithdrawals } from "./useWithdrawals"

const REMINDER_OPTIONS: { every: TopUpReminderEvery | undefined; label: string }[] = [
  { every: undefined, label: "Off" },
  { every: "week", label: "Every week" },
  { every: "two-weeks", label: "Every 2 weeks" },
  { every: "month", label: "Every month" },
]

/** What reached, or should reach, the card: the payout once it landed, else the quote, else the burn. */
function topUpFigure(record: WithdrawalRecord): string {
  const symbol = record.swapOutput ?? record.tokenSymbol
  const raw = record.receivedAmount ?? record.swapEstimatedOut
  const decimals = record.swapOutput ? record.swapOutputDecimals : record.tokenDecimals
  if (raw && decimals !== undefined)
    return `${tokenAmount(formatUnits(BigInt(raw), decimals))} ${symbol}`
  return `${tokenAmount(record.amount)} ${record.tokenSymbol}`
}

function ReminderSheet({ onClose }: { onClose: () => void }) {
  const reminder = useTopUpReminder()
  return (
    <Modal variant="bare" label="Top-up reminder" className="ww-deposit-warning" onClose={onClose}>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <div className="ww-sheet__title" style={{ gap: 10 }}>
        <GradientText size={24} weight={700}>
          Top-up reminder
        </GradientText>
        <small>
          zk.money can't see your ether.fi Cash balance. Pick how often to be reminded to top up.
        </small>
      </div>
      <div className="ww-fund__fields" role="radiogroup" aria-label="Remind me">
        {REMINDER_OPTIONS.map(({ every, label }) => (
          <label key={label} className="ww-sheet__fact" style={{ cursor: "pointer" }}>
            <span>{label}</span>
            <input
              type="radio"
              name="top-up-reminder"
              checked={reminder?.every === every}
              onChange={() => {
                saveTopUpReminder(every && { every, since: Date.now() })
                onClose()
              }}
            />
          </label>
        ))}
      </div>
    </Modal>
  )
}

/**
 * The home card's "Top up card" row, once an ether.fi Cash address is saved: it opens the withdrawal
 * to that address with the last asset and preset amounts, and follows the latest top-up until it lands.
 */
export function CardTopUpRow() {
  const available = useEtherfiAvailable()
  const saved = useSavedEtherfiAddress()
  if (!available || !saved) return null
  return <CardTopUpRowFor address={saved} />
}

function CardTopUpRowFor({ address }: { address: Address }) {
  const navigate = useNavigate()
  const guard = useActionGuard()
  const { records } = useWithdrawals()
  const reminder = useTopUpReminder()
  const [sheet, setSheet] = useState<"top-up" | "reminder">()
  const now = Date.now()
  const status = topUpStatus(records, address, now)
  const due = topUpReminderDue(reminder, records, address, now)

  const subtitle =
    status?.kind === "pending"
      ? `${topUpFigure(status.record)} on its way`
      : status?.kind === "attention"
      ? "Your last top-up needs attention"
      : status?.kind === "arrived"
      ? `${topUpFigure(status.record)} arrived`
      : due
      ? "Time to top up your card"
      : `${ETHERFI_CONTACT_NAME} · ${shortL1Addr(address)}`

  const open = () =>
    status?.kind === "attention"
      ? navigate("/activity")
      : guard("withdraw", () => {
          fireEvent("withdraw_opened", { method: "card" })
          setSheet("top-up")
        })

  return (
    <>
      <div className="ww-deposit__actions ww-card-top-up" data-due={due || undefined}>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-deposit__connect"
          style={{ flex: 1, background: "none" }}
          onClick={open}
        >
          <span className="ww-deposit__connect-icon" style={{ width: 40, height: 40 }}>
            <Icon name="bank" size={18} color="#fff" />
          </span>
          <span className="ww-deposit__connect-text">
            <b>Top up card</b>
            <span aria-busy={status?.kind === "pending" || undefined}>{subtitle}</span>
          </span>
        </button>
        <button
          type="button"
          className="zkm-btn-reset"
          style={{ paddingInline: 12, color: "var(--text-secondary)" }}
          aria-label="Top-up reminder"
          onClick={() => setSheet("reminder")}
        >
          <Icon name="bell" size={18} />
        </button>
      </div>
      {sheet === "reminder" && <ReminderSheet onClose={() => setSheet(undefined)} />}
      {sheet === "top-up" && (
        <WithdrawToWalletModal
          recipient={address}
          walletName={ETHERFI_CONTACT_NAME}
          receiveAsset={lastTopUpAsset(records, address)}
          receiveAssets={ETHERFI_RECEIVE_ASSETS}
          assetNote={`ether.fi Cash credits ${ETHERFI_ASSETS_COPY}.`}
          topUp={{ presets: CARD_TOP_UP_PRESETS }}
          onClose={() => setSheet(undefined)}
          onDone={() => setSheet(undefined)}
        />
      )}
    </>
  )
}
