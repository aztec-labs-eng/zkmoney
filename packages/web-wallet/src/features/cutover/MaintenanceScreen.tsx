/**
 * M0, the web during the window (Figma 375:29151 / 409:33371), and M1, the "Withdraw now" sheet
 * it opens (375:29315 / 409:33478).
 */
import { useState } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { maintenanceCopy as copy } from "./cutoverCopy"
import {
  Badge,
  BalanceCard,
  CutoverPage,
  CutoverSheet,
  Lead,
  SheetTitle,
  TextButton,
  Title,
  type CutoverAccount,
} from "./parts"

export interface MaintenanceBalances {
  total: string
  spendable: string
  savings: string
}

/** "02h45" for the time left; "00h00" once the window has passed. */
export function remainingLabel(ms: number): string {
  const minutes = Math.max(0, Math.ceil(ms / 60_000))
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return `${String(h).padStart(2, "0")}h${String(m).padStart(2, "0")}`
}

/** The local wall-clock time, "08:00". */
export const clockLabel = (at: number) =>
  new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })

export function MaintenanceScreen({
  account,
  balances,
  startedAt,
  endsAt,
  now,
  notified,
  onNotify,
  onGetDesktopApp,
  walletFee,
}: {
  account?: CutoverAccount
  balances: MaintenanceBalances
  startedAt: number
  endsAt: number
  now: number
  /** The user asked to be told, and the page can. */
  notified: boolean
  onNotify: () => void
  onGetDesktopApp: () => void
  /** The own-wallet fee, "$1.65". */
  walletFee: string
}) {
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const share = Math.min(1, Math.max(0, (now - startedAt) / Math.max(1, endsAt - startedAt)))
  const notify = (
    <PrimaryGradientButton
      title={notified ? copy.notified : copy.notify}
      leadingIcon="bell"
      isDisabled={notified}
      testId="cutover-notify"
      onClick={onNotify}
    />
  )
  return (
    <>
      <CutoverPage account={account} testId="cutover-maintenance">
        <Badge icon="tools" size={80} />
        <div className="ww-cutover__intro">
          <Title>{copy.title}</Title>
          <Lead>{copy.body}</Lead>
        </div>
        <BalanceCard
          label={copy.balance}
          total={balances.total}
          spendable={balances.spendable}
          savings={balances.savings}
        />
        <div className="ww-cutover__card ww-cutover__eta">
          <span className="ww-cutover__caption">{copy.remaining}</span>
          <b data-testid="cutover-remaining">{remainingLabel(endsAt - now)}</b>
          <div
            className="ww-cutover__track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(share * 100)}
          >
            <span style={{ width: `${share * 100}%` }} />
          </div>
          <div className="ww-cutover__ends">
            <span>{copy.started(clockLabel(startedAt))}</span>
            <span>{copy.back(clockLabel(endsAt))}</span>
          </div>
        </div>
        <div className="ww-cutover__actions">
          {notify}
          <TextButton testId="cutover-need-funds" onClick={() => setWithdrawOpen(true)}>
            {copy.needFunds}
          </TextButton>
        </div>
      </CutoverPage>
      {withdrawOpen && (
        <CutoverSheet
          label={copy.sheet.title}
          testId="cutover-withdraw-now"
          onClose={() => setWithdrawOpen(false)}
        >
          <Badge icon="logout" />
          <SheetTitle>{copy.sheet.title}</SheetTitle>
          <Lead>{copy.sheet.body}</Lead>
          <div className="ww-cutover__needs">
            <span className="ww-cutover__eyebrow">{copy.sheet.eyebrow}</span>
            <ul>
              {copy.sheet.needs(walletFee).map((need) => (
                <li key={need}>{need}</li>
              ))}
            </ul>
          </div>
          <PrimaryGradientButton
            title={copy.sheet.button}
            trailingIcon="share-box"
            testId="cutover-get-desktop"
            onClick={onGetDesktopApp}
          />
          <button
            type="button"
            className="zkm-btn-reset ww-cutover__text-btn"
            disabled={notified}
            onClick={() => {
              setWithdrawOpen(false)
              onNotify()
            }}
          >
            {copy.sheet.wait}
            <u>{copy.sheet.waitLink}</u>
          </button>
        </CutoverSheet>
      )}
    </>
  )
}
