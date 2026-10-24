/** The "Pay from zk.money" route's recipient, figures and progress, in the Figma's withdraw steps. */
import { isAddress, type Address } from "viem"
import {
  ConfirmationSheetDetailRow,
  PrimaryGradientButton,
  Spinner,
  TextField,
} from "@obsidion/web-ds"
import { shortL1Addr, usdAtomicFloor } from "../../ui/format"
import { ScreeningNotice, type useScreenedAddress } from "../../ui/screening"
import { Banner, Eyebrow, FrozenExitCard, Lead, Step, Title } from "./frozenExitParts"
import type { ZkMoneyExitStage } from "./zkMoneyExit"

export const zkStep = (n: number) => `WITHDRAW · STEP ${n} OF 3`

export function ZkMoneyRoute(props: {
  destination: string
  onDestination: (value: string) => void
  checked: boolean
  onChecked: (value: boolean) => void
  to: Address | null
  screening: ReturnType<typeof useScreenedAddress>
  /** Shown in place of the figures while they are not read. */
  status?: string
  amount: bigint
  fee?: bigint
}) {
  const { destination, to, screening, amount, fee } = props
  return (
    <>
      <div className="ww-frozen-exit__to">
        <span className="ww-frozen-exit__label">Withdraw to</span>
        <TextField
          label="Ethereum address"
          placeholder="0x…"
          value={destination}
          onChange={props.onDestination}
          error={
            destination && !isAddress(destination)
              ? "That isn't a valid Ethereum address"
              : undefined
          }
        />
        <span className="ww-frozen-exit__hint">
          Paste an Ethereum address you control. Sends cannot be reversed.
        </span>
      </div>
      {to && (
        <>
          <div className="ww-frozen-exit__box ww-frozen-exit__address">
            <span>Check the first and last characters match</span>
            <code>{to}</code>
          </div>
          <label className="ww-frozen-exit__confirm">
            <input
              type="checkbox"
              checked={props.checked}
              onChange={(e) => props.onChecked(e.target.checked)}
            />
            I checked this address. Funds sent to a wrong address cannot be recovered.
          </label>
        </>
      )}
      {to && !screening.cleared && (
        <ScreeningNotice
          verdict={screening.verdict}
          checkingCopy="Checking address…"
          blockedFallback="This address can't be used here. Use a different one."
          errorCopy="Couldn't verify this address. Check your internet connection and retry."
          onRetry={screening.rescreen}
        />
      )}
      <div className="ww-frozen-exit__box">
        <ConfirmationSheetDetailRow
          label="You send"
          value={props.status ?? usdAtomicFloor(amount)}
        />
        <ConfirmationSheetDetailRow
          label="Network fee"
          value={fee === undefined ? "…" : `-${usdAtomicFloor(fee)}`}
        />
        <ConfirmationSheetDetailRow
          label="You receive"
          value={fee === undefined ? "…" : usdAtomicFloor(amount > fee ? amount - fee : 0n)}
        />
        {to && <ConfirmationSheetDetailRow label="To" value={shortL1Addr(to)} />}
      </div>
      <Banner
        tone="error"
        title="This cannot be undone"
        body="Funds leave zk.money for good once sent."
      />
    </>
  )
}

export function ZkMoneyProgress({ stage, to }: { stage: ZkMoneyExitStage; to: Address }) {
  if (stage === "preparing")
    return (
      <FrozenExitCard>
        <Banner
          tone="warning"
          title="Keep zk.money open"
          body="Leaving now restarts the withdrawal."
        />
        <Spinner size={40} />
        <Eyebrow>{zkStep(2)}</Eyebrow>
        <Title>Preparing your withdrawal</Title>
        <Lead>We are building your proof on this device. Nothing has moved yet.</Lead>
        <p className="ww-sheet__note">When this finishes it is safe to close the app.</p>
      </FrozenExitCard>
    )
  return (
    <FrozenExitCard>
      <Banner
        tone="success"
        title="Safe to close the app"
        body="We will finish in the background. Come back any time."
      />
      <Eyebrow>{zkStep(3)}</Eyebrow>
      <Title>Sending your funds</Title>
      <Lead>Your signature is in and the transaction is on its way.</Lead>
      <ol className="ww-frozen-exit__box ww-frozen-exit__steps">
        <Step state="done" label="Withdraw from zk.money" />
        <Step state="active" label={`Send to ${shortL1Addr(to)}`} />
        <Step state="todo" label="Confirmed on Ethereum" />
      </ol>
    </FrozenExitCard>
  )
}

export function ZkMoneyDone(props: {
  sent: bigint
  left: bigint
  to: Address
  onClose: () => void
}) {
  return (
    <FrozenExitCard>
      <Title>{`Funds sent to ${shortL1Addr(props.to)}`}</Title>
      <Lead>
        {usdAtomicFloor(props.sent)} is on its way to Ethereum.
        {props.left > 0n &&
          ` ${usdAtomicFloor(props.left)} can't be withdrawn yet. Come back later to withdraw it.`}
      </Lead>
      <div className="ww-frozen-exit__box ww-frozen-exit__address">
        <span>To</span>
        <code>{props.to}</code>
      </div>
      <PrimaryGradientButton
        title="Close"
        onClick={props.onClose}
        style={{ width: "100%", height: 48 }}
      />
    </FrozenExitCard>
  )
}
