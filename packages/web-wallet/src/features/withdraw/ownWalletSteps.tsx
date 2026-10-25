/** The own-wallet route's steps (Figma "Withdraw with your own wallet", flow 1). */
import { useEffect, useState } from "react"
import { formatUnits, isAddress, type Address, type Hex } from "viem"
import { useConnect, useConnectors, type Connector } from "wagmi"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { TextField } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { HashRow, l1TxUrl } from "../../ui/detailRows"
import { usdAtomicFloor } from "../../ui/format"
import { ScreeningNotice, type useScreenedAddress } from "../../ui/screening"
import connectIcon from "../../assets/deposit/eth-fill.svg"
import { isWalletRejection, type useL1Wallet } from "../deposit/l1Wallet"
import type { L1ExitStage } from "../deposit/sipaRecovery"
import type { FrozenExitDone, FrozenExitSent, FrozenFunds } from "./frozenExitParts"
import {
  AddressChunks,
  CannotUndo,
  Fact,
  FooterNote,
  glyphs,
  KeepOpen,
  Primary,
  ProgressRing,
  shortAddr,
  Steps,
  Summary,
  Tertiary,
  WithdrawFrame,
  type SummaryRow,
} from "./withdrawFlow"

const step = (n: number) => `OWN WALLET · STEP ${n} OF 4`

type L1Wallet = ReturnType<typeof useL1Wallet>

/** EIP-6963 wallets this browser announced, one per name. */
function useDetectedWallets() {
  const seen = new Set<string>()
  return useConnectors().filter((c) => {
    if (c.type !== "injected" || !c.icon || seen.has(c.name)) return false
    seen.add(c.name)
    return true
  })
}

export function WalletConnectStep(props: {
  l1: L1Wallet
  chainName: string
  chainId: number
  bridgeMode: boolean
  destination: string
  onDestination: (value: string) => void
  onBack: () => void
  onContinue: () => void
}) {
  const { l1, bridgeMode, destination } = props
  const detected = useDetectedWallets()
  const { connectAsync, isPending } = useConnect()
  const [picked, setPicked] = useState<Connector | "other">()
  const choice = picked ?? detected[0] ?? "other"

  const connect = async () => {
    if (choice === "other") return l1.connect()
    try {
      await connectAsync({ connector: choice, chainId: props.chainId })
    } catch (e) {
      if (!isWalletRejection(e)) showReportableError(e, "withdraw:connect-wallet")
    }
  }

  const ready = bridgeMode ? isAddress(destination) : !!l1.account && !l1.wrongChain
  const action =
    bridgeMode || ready
      ? { title: "Continue", onClick: props.onContinue, disabled: !ready }
      : l1.account
      ? {
          title: `Switch to ${props.chainName}`,
          onClick: () => void l1.switchNetwork(),
          disabled: l1.connecting,
        }
      : {
          title: "Connect wallet",
          onClick: () => void connect(),
          disabled: l1.connecting || isPending,
        }

  return (
    <WithdrawFrame
      onBack={props.onBack}
      hero={glyphs.withdraw}
      eyebrow={step(1)}
      title="Connect your wallet"
      lead={
        bridgeMode
          ? "Enter the Ethereum account that will receive your funds. You approve with it in your browser and pay the gas in ETH."
          : "Choose the Ethereum wallet that will receive your funds. You pay the gas from it in ETH."
      }
      footer={
        <>
          <Primary {...action} />
          <Tertiary onClick={props.onBack}>Back</Tertiary>
        </>
      }
    >
      {bridgeMode ? (
        <TextField
          label="Your Ethereum address"
          placeholder="0x…"
          value={destination}
          onChange={props.onDestination}
          error={
            destination && !isAddress(destination)
              ? "That isn't a valid Ethereum address"
              : undefined
          }
        />
      ) : (
        <div className="ww-wf__card ww-wf__wallets" role="radiogroup" aria-label="Wallet">
          {l1.account ? (
            <WalletRow
              icon={detected.find((c) => c.name === l1.walletName)?.icon ?? connectIcon}
              name={`${l1.walletName ?? "Wallet"} · ${shortAddr(l1.account)}`}
              tag="Connected"
              checked
              onSelect={() => void l1.connect()}
            />
          ) : (
            <>
              {detected.map((c) => (
                <WalletRow
                  key={c.uid}
                  icon={c.icon!}
                  name={c.name}
                  tag="Detected"
                  checked={choice === c}
                  onSelect={() => setPicked(c)}
                />
              ))}
              <WalletRow
                icon={connectIcon}
                name="WalletConnect"
                checked={choice === "other"}
                onSelect={() => setPicked("other")}
              />
            </>
          )}
        </div>
      )}
      <Fact>Works even while zk.money upgrades</Fact>
    </WithdrawFrame>
  )
}

function WalletRow(props: {
  icon: string
  name: string
  tag?: string
  checked: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.checked}
      className="zkm-btn-reset ww-wf__card ww-wf__wallet"
      onClick={props.onSelect}
    >
      <img src={props.icon} alt="" />
      <b>{props.name}</b>
      {props.tag && <span>{props.tag}</span>}
    </button>
  )
}

/** sUSDS share count, to two decimals. */
const shares = (amount: bigint) => Number(formatUnits(amount, DEFAULT_DECIMALS)).toFixed(2)

export function WalletReviewStep(props: {
  to: Address | null
  walletName: string | null
  screening: ReturnType<typeof useScreenedAddress>
  funds?: FrozenFunds
  /** Shown in place of the figures while they are not read. */
  status?: string
  /** The modeled gas for every refund, in USD. */
  gasUsd?: bigint
  shareUsd: (shares: bigint) => bigint
  savingsSymbol: string
  sent?: FrozenExitSent
  ready: boolean
  failed: boolean
  onRetry: () => void
  onConfirm: () => void
  onBack: () => void
}) {
  const { to, funds, shareUsd, savingsSymbol } = props
  const savings = funds?.savings
  const total = funds ? funds.main.refundable + (savings ? shareUsd(savings.refundable) : 0n) : 0n
  const waiting = funds ? funds.main.waiting + (savings ? shareUsd(savings.waiting) : 0n) : 0n
  // Open links this browser recorded that the refund found no escrow notes for.
  const missing =
    funds && funds.openLinks > funds.main.links ? funds.openLinks - funds.main.links : 0n
  // Savings pays out its own token, so both tokens are named only when both pay out.
  const receive = !savings?.refundable
    ? usdAtomicFloor(funds?.main.refundable ?? 0n)
    : [
        ...(funds?.main.refundable ? [`${usdAtomicFloor(funds.main.refundable)} in DAI`] : []),
        `${shares(savings.refundable)} ${savingsSymbol}`,
      ].join(" + ")
  const rows: SummaryRow[] = [
    ...(to
      ? [
          {
            label: "To",
            value: props.walletName ? `${props.walletName} · ${shortAddr(to)}` : shortAddr(to),
          },
        ]
      : []),
    { label: "Amount", value: props.status ?? usdAtomicFloor(total) },
    ...(funds?.main.links
      ? [{ label: "From payment links", value: usdAtomicFloor(funds.main.links) }]
      : []),
    ...(savings?.refundable
      ? [{ label: "From Savings", value: `${shares(savings.refundable)} ${savingsSymbol}` }]
      : []),
    ...(missing ? [{ label: "Not in this refund", value: usdAtomicFloor(missing) }] : []),
    ...(funds?.savingsFailed
      ? [{ label: "Savings", value: "Couldn't check. Try again later." }]
      : []),
    ...(waiting ? [{ label: "Not yet withdrawable", value: usdAtomicFloor(waiting) }] : []),
    {
      label: "Network fee",
      value:
        props.gasUsd === undefined
          ? "Gas in ETH, from your wallet"
          : `~${usdAtomicFloor(props.gasUsd)} in ETH, from your wallet`,
    },
    ...(funds
      ? (["divider", { label: "You receive", value: receive, total: true }] as SummaryRow[])
      : []),
  ]
  return (
    <WithdrawFrame
      onBack={props.onBack}
      eyebrow={step(2)}
      title="Review your withdrawal"
      lead="Everything moves at once. The gas is paid in ETH from your wallet."
      footer={
        <>
          {props.failed ? (
            <Primary title="Try again" onClick={props.onRetry} />
          ) : (
            <Primary title="Confirm withdrawal" disabled={!props.ready} onClick={props.onConfirm} />
          )}
          <Tertiary onClick={props.onBack}>Back</Tertiary>
        </>
      }
    >
      <Summary rows={rows} />
      {to && !props.screening.cleared && (
        <ScreeningNotice
          verdict={props.screening.verdict}
          checkingCopy="Checking address…"
          blockedFallback="This address can't be used here. Use a different one."
          errorCopy="Couldn't verify this address. Check your internet connection and retry."
          onRetry={props.screening.rescreen}
        />
      )}
      {!!missing && (
        <p className="ww-wf__note">
          The refund couldn't find some of your payment links. Contact support before you clear this
          browser's data.
        </p>
      )}
      {props.sent && (
        <>
          <p className="ww-wf__note">
            {usdAtomicFloor(props.sent.refunded)} already sent. Withdraw again to send the rest.
          </p>
          <HashRows hashes={props.sent.hashes} />
        </>
      )}
      <CannotUndo />
    </WithdrawFrame>
  )
}

/** Minutes and seconds since the screen opened. The proof reports no progress of its own. */
export function useElapsed() {
  const [start] = useState(Date.now)
  const [now, setNow] = useState(start)
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const s = Math.floor((now - start) / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

export function WalletPreparing({
  sent,
  bridgeMode,
}: {
  sent?: FrozenExitSent
  bridgeMode: boolean
}) {
  const elapsed = useElapsed()
  return (
    <WithdrawFrame
      layout="single"
      before={
        <>
          <KeepOpen />
          <ProgressRing value={elapsed} caption="Elapsed" />
        </>
      }
      eyebrow={step(3)}
      title="Preparing your withdrawal"
      lead={`We are building your proof on this device. ${
        sent ? `${usdAtomicFloor(sent.refunded)} sent so far.` : "Nothing has moved yet."
      }`}
      footer={
        <FooterNote>{`Next, you approve the transfer in ${
          bridgeMode ? "your browser" : "your wallet"
        }.`}</FooterNote>
      }
    />
  )
}

export function WalletApprove(props: {
  stage: L1ExitStage
  walletName: string | null
  total: bigint
  sent?: FrozenExitSent
  bridgeMode: boolean
}) {
  const where = props.bridgeMode ? "your browser" : "your wallet"
  const app = props.bridgeMode ? "your browser" : props.walletName ?? "your wallet"
  const confirming = props.stage === "confirming"
  return (
    <WithdrawFrame
      layout="single"
      hero={glyphs.sign}
      eyebrow={step(4)}
      title={`Approve the transfer in ${where}`}
      lead={`Open ${app} and approve the transfer. Waiting for Ethereum confirmation.`}
      footer={<FooterNote>You can close zk.money once the transfer is confirmed.</FooterNote>}
    >
      <Steps
        head={["Sending", usdAtomicFloor(props.total)]}
        steps={[
          { state: "done", label: "Proof ready", detail: "Done" },
          {
            state: confirming ? "done" : "active",
            label: `Approve in ${app}`,
            detail: confirming ? "Done" : "Waiting for you",
          },
          { state: confirming ? "active" : "todo", label: "Confirmed on Ethereum" },
        ]}
      />
      {props.sent && (
        <p className="ww-wf__note">{usdAtomicFloor(props.sent.refunded)} sent so far.</p>
      )}
    </WithdrawFrame>
  )
}

export function WalletDone(props: {
  done: FrozenExitDone
  walletName: string | null
  onClose: () => void
}) {
  const { done } = props
  const url = done.hashes.length === 1 ? l1TxUrl(done.hashes[0]) : undefined
  const where = props.walletName
    ? `${props.walletName} (${shortAddr(done.to)})`
    : shortAddr(done.to)
  return (
    <WithdrawFrame
      hero={glyphs.done}
      title={`${usdAtomicFloor(done.refunded)} withdrawn`}
      lead={`It's in ${where}.${
        done.left > 0n
          ? ` ${usdAtomicFloor(done.left)} can't be withdrawn yet. Come back later to withdraw it.`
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
      <AddressChunks label="To" address={done.to} />
      {!url && <HashRows hashes={done.hashes} />}
    </WithdrawFrame>
  )
}

const HashRows = ({ hashes }: { hashes: Hex[] }) => (
  <>
    {hashes.map((hash) => (
      <HashRow key={hash} label="Transaction ID" hash={hash} url={l1TxUrl(hash)} />
    ))}
  </>
)
