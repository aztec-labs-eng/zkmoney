/** The "Withdraw to Ethereum" route's steps (Figma W3 to W8, flow 2). */
import { getAddress, isAddress, type Address, type Hex } from "viem"
import { shortL1Addr, usdAtomicFloor } from "../../ui/format"
import { ScreeningNotice, type useScreenedAddress } from "../../ui/screening"
import { l1TxUrl } from "../../ui/detailRows"
import { loadWalletIdentity } from "../identity/walletIdentity"
import clipboard from "../../assets/withdraw/clipboard.svg"
import checkCircle14 from "../../assets/withdraw/check-circle-14.svg"
import checkboxTick from "../../assets/withdraw/checkbox-tick.svg"
import { useElapsed } from "./ownWalletSteps"
import {
  AddressChunks,
  Banner,
  CannotUndo,
  FooterNote,
  glyphs,
  KeepOpen,
  Primary,
  ProgressRing,
  Steps,
  Summary,
  Tertiary,
  WithdrawFrame,
} from "./withdrawFlow"
import type { ZkMoneyExitStage } from "./zkMoneyExit"

const step = (n: number) => `WITHDRAW · STEP ${n} OF 5`

const receive = (amount: bigint, fee: bigint) => (amount > fee ? amount - fee : 0n)

export function ZkDestination(props: {
  destination: string
  onDestination: (value: string) => void
  checked: boolean
  onChecked: (value: boolean) => void
  to: Address | null
  screening: ReturnType<typeof useScreenedAddress>
  onContinue: () => void
  onBack: () => void
}) {
  const { destination, to, screening } = props
  const invalid = !!destination && !isAddress(destination)
  const paste = async () => {
    const text = await navigator.clipboard.readText().catch(() => "")
    if (text) props.onDestination(text.trim())
  }
  return (
    <WithdrawFrame
      onBack={props.onBack}
      eyebrow={step(1)}
      title="Where should we send it?"
      lead="Paste an Ethereum address you control. Sends cannot be reversed."
      footer={
        <>
          <Primary
            title="Continue"
            disabled={!to || !props.checked || !screening.cleared}
            onClick={props.onContinue}
          />
          <Tertiary onClick={props.onBack}>Back</Tertiary>
        </>
      }
    >
      <div className="ww-wf__field">
        <label htmlFor="ww-wf-address">Ethereum address</label>
        <div className="ww-wf__input" data-state={to ? "valid" : invalid ? "invalid" : undefined}>
          <input
            id="ww-wf-address"
            placeholder="0x…"
            autoComplete="off"
            spellCheck={false}
            value={destination}
            onChange={(e) => props.onDestination(e.target.value)}
          />
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable"
            onClick={() => void paste()}
          >
            <img src={clipboard} alt="" width={14} height={14} />
            Paste
          </button>
        </div>
        {to && (
          <span className="ww-wf__helper">
            <img src={checkCircle14} alt="" width={14} height={14} />
            Valid Ethereum address
          </span>
        )}
        {invalid && (
          <span className="ww-wf__helper" data-state="invalid">
            That isn't a valid Ethereum address
          </span>
        )}
      </div>
      {to && (
        <>
          <AddressChunks label="Check the first and last characters match" address={to} />
          <label className="ww-wf__card ww-wf__confirm">
            <input
              type="checkbox"
              checked={props.checked}
              onChange={(e) => props.onChecked(e.target.checked)}
            />
            <span className="ww-wf__checkbox" aria-hidden>
              {props.checked && <img src={checkboxTick} alt="" width={14} height={14} />}
            </span>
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
    </WithdrawFrame>
  )
}

export function ZkReview(props: {
  to: Address
  amount: bigint
  fee?: bigint
  /** Shown in place of the figures while they are not read. */
  status?: string
  failed: boolean
  signing: boolean
  onRetry: () => void
  onWithdraw: () => void
  onSign: () => void
  onCancelSign: () => void
  onBack: () => void
}) {
  const { to, amount, fee } = props
  const handle = loadWalletIdentity()?.handle
  return (
    <WithdrawFrame
      onBack={props.onBack}
      eyebrow={step(2)}
      title="Review your withdrawal"
      lead="Last look before you sign."
      footer={
        <>
          {props.failed ? (
            <Primary title="Try again" onClick={props.onRetry} />
          ) : (
            <Primary title="Withdraw" disabled={fee === undefined} onClick={props.onWithdraw} />
          )}
          <Tertiary onClick={props.onBack}>Back</Tertiary>
        </>
      }
      overlay={
        props.signing &&
        fee !== undefined && (
          <PasskeySheet
            rows={[
              {
                label: "Message",
                value: `Withdraw ${usdAtomicFloor(receive(amount, fee))} to ${shortL1Addr(to)}`,
              },
              ...(handle ? [{ label: "From", value: `${handle}.zk.money` }] : []),
              "divider",
              { label: "Network fee", value: `${usdAtomicFloor(fee)}, from the amount` },
            ]}
            onSign={props.onSign}
            onCancel={props.onCancelSign}
          />
        )
      }
    >
      <Summary
        rows={[
          { label: "You send", value: props.status ?? usdAtomicFloor(amount) },
          {
            label: "Network fee",
            value: fee === undefined ? "…" : `-${usdAtomicFloor(fee)}`,
            tone: "fee",
          },
          "divider",
          {
            label: "You receive",
            value: fee === undefined ? "…" : usdAtomicFloor(receive(amount, fee)),
            total: true,
          },
        ]}
      />
      <AddressChunks label="To" address={to} />
      <CannotUndo />
    </WithdrawFrame>
  )
}

/** The step before the browser's passkey prompt (W5). */
function PasskeySheet(props: {
  rows: Parameters<typeof Summary>[0]["rows"]
  onSign: () => void
  onCancel: () => void
}) {
  return (
    <div className="ww-wf__scrim" role="dialog" aria-modal aria-label="Confirm with your passkey">
      <div className="ww-wf__sheet">
        <span className="ww-wf__handle" aria-hidden />
        <div className="ww-wf__intro" data-hero>
          <div className="ww-wf__hero">
            <div className="ww-wf__glyph">{glyphs.sign}</div>
          </div>
          <div className="ww-wf__header">
            <h2 className="ww-wf__title">Confirm with your passkey</h2>
            <p className="ww-wf__lead">Your passkey approves this one action. It costs nothing.</p>
          </div>
        </div>
        <Summary rows={props.rows} />
        <div className="ww-wf__actions">
          <Primary title="Use passkey" onClick={props.onSign} />
          <Tertiary onClick={props.onCancel}>Cancel</Tertiary>
        </div>
      </div>
    </div>
  )
}

export function ZkProgress(props: { stage: ZkMoneyExitStage; to: Address; receive: bigint }) {
  const elapsed = useElapsed()
  if (props.stage === "preparing")
    return (
      <WithdrawFrame
        layout="single"
        before={
          <>
            <KeepOpen />
            <ProgressRing value={elapsed} caption="Elapsed" />
          </>
        }
        eyebrow={step(4)}
        title="Preparing your withdrawal"
        lead="We are building your proof on this device. Nothing has moved yet."
        footer={<FooterNote>When this finishes it is safe to close the app.</FooterNote>}
      />
    )
  return (
    <WithdrawFrame
      layout="single"
      before={
        <Banner
          tone="ok"
          title="Safe to close the app"
          body="We will finish in the background. Come back any time."
        />
      }
      eyebrow={step(5)}
      title="Sending your funds"
      lead="Your signature is in and the transaction is on its way."
      footer={<FooterNote>Reopening the app shows this screen until it is done.</FooterNote>}
    >
      <Steps
        head={["Sending", usdAtomicFloor(props.receive)]}
        steps={[
          { state: "done", label: "Withdraw from zk.money", detail: "Done" },
          { state: "active", label: `Send to ${shortL1Addr(props.to)}`, detail: "In progress" },
          { state: "todo", label: "Confirmed on Ethereum" },
        ]}
      />
    </WithdrawFrame>
  )
}

export function ZkDone(props: {
  sent: bigint
  fee: bigint
  left: bigint
  to: Address
  hash?: Hex
  onClose: () => void
}) {
  const url = props.hash && l1TxUrl(props.hash)
  const [whole, cents] = usdAtomicFloor(props.sent).split(".")
  return (
    <WithdrawFrame
      hero={glyphs.done}
      title={`Funds sent to ${shortL1Addr(getAddress(props.to))}`}
      lead={`Your withdrawal is confirmed on Ethereum.${
        props.left > 0n
          ? ` ${usdAtomicFloor(props.left)} can't be withdrawn yet. Come back later to withdraw it.`
          : ""
      }`}
      footer={
        <>
          {url && (
            <Primary
              title="View transaction"
              onClick={() => window.open(url, "_blank", "noopener")}
            />
          )}
          <Tertiary onClick={props.onClose}>Close</Tertiary>
        </>
      }
    >
      <div className="ww-wf__card ww-wf__sent">
        <span>Sent</span>
        <b>
          {whole}
          {cents && <small>.{cents}</small>}
        </b>
        <small>{`${usdAtomicFloor(props.sent + props.fee)} minus ${usdAtomicFloor(
          props.fee,
        )} fee`}</small>
      </div>
      <AddressChunks label="To" address={props.to} />
    </WithdrawFrame>
  )
}
