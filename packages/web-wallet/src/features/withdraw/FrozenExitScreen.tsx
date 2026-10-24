/**
 * Withdraw on a deployment whose portal is frozen: refunds all the account's funds to the user's own
 * L1 wallet, which sends each refund itself. There is no amount to choose. The pieces below the
 * screen are exported so a two-route Withdraw can host the wallet route.
 */
import { useEffect, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { isAddress, type Address, type Hex } from "viem"
import { useAccountContext, useAztecContext } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  DoubleCheckIcon,
  GradientText,
  Icon,
  PrimaryGradientButton,
  Spinner,
  TextField,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { showReportableError } from "../../errors/errorModal"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { HashRow, l1TxUrl } from "../../ui/detailRows"
import { shortL1Addr, usdAtomicFloor } from "../../ui/format"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { isWalletRejection, useL1Wallet } from "../deposit/l1Wallet"
import {
  desktopBridgeChannel,
  injectedWalletChannel,
  type L1ExitStage,
} from "../deposit/sipaRecovery"
import { ExitWalletRow } from "./ExitWalletRow"
import { frozenExitRuntime, frozenExitSummary, runFrozenExit } from "./frozenExit"
import { usePortalFrozen } from "./portalFrozen"

export type FrozenExitSummary = { refundable: bigint; waiting: bigint }
export type FrozenExitSent = { refunded: bigint; hashes: Hex[] }
export type FrozenExitDone = FrozenExitSent & { left: bigint; to: Address }

const STEPS = 3
const step = (n: number) => `OWN WALLET · STEP ${n} OF ${STEPS}`

export function FrozenExitScreen() {
  const config = getConfig()
  const navigate = useNavigate()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const bridgeMode = isDesktopL1SubmitActive()
  // The build can freeze before its portal does, and refunds need the frozen portal.
  const portalFrozen = usePortalFrozen()
  const [destination, setDestination] = useState("")
  const [summary, setSummary] = useState<FrozenExitSummary>()
  const [scan, setScan] = useState(0)
  const [scanFailed, setScanFailed] = useState(false)
  const [stage, setStage] = useState<L1ExitStage | "proving">()
  const [sent, setSent] = useState<FrozenExitSent>()
  const [done, setDone] = useState<FrozenExitDone>()

  const chain =
    obsidionWallet && obsidionAccount ? { wallet: obsidionWallet, account: obsidionAccount } : null

  useEffect(() => {
    if (!chain || !portalFrozen) return
    let live = true
    setSummary(undefined)
    setScanFailed(false)
    frozenExitRuntime(chain)
      .then(frozenExitSummary)
      .then((s) => live && setSummary(s))
      .catch((e) => {
        if (!live) return
        setScanFailed(true)
        showReportableError(e, "withdraw:frozen-scan")
      })
    return () => {
      live = false
    }
  }, [chain?.wallet, chain?.account, portalFrozen, scan])

  // The desktop helper page picks its account after the refund is proven, so the user names it and
  // the helper refuses any other payer.
  const to = bridgeMode
    ? isAddress(destination)
      ? (destination as Address)
      : null
    : l1.wrongChain
    ? null
    : l1.account
  const screening = useScreenedAddress(to, "withdraw")
  const ready = !!chain && !!to && screening.cleared && !!summary?.refundable
  const home = () => navigate("/")

  const submit = async () => {
    if (!chain || !to) return
    setStage("proving")
    setSent(undefined)
    try {
      const runtime = await frozenExitRuntime(chain, to)
      const channel = bridgeMode
        ? desktopBridgeChannel({
            destination: to,
            from: to,
            chainId: config.l1ChainId,
            publicClient: l1PublicClient(config),
            display: { title: "Withdraw from zk.money", lines: [["To", to]] },
            onStage: setStage,
          })
        : await injectedWalletChannel(config, { from: to, onStage: setStage })
      const result = await runFrozenExit(runtime, channel, (progress) => {
        setSent(progress)
        setStage("proving")
      })
      setDone({
        refunded: result.refunded,
        hashes: result.hashes,
        left: result.stranded + result.waiting,
        to,
      })
    } catch (e) {
      if (!isWalletRejection(e))
        showReportableError(e, "withdraw:frozen-refund", { title: "Withdrawal stopped" })
      setScan((n) => n + 1)
    } finally {
      setStage(undefined)
    }
  }

  if (done) return <FrozenExitDoneCard done={done} onClose={home} />
  if (stage === "proving") return <FrozenExitPreparing sent={sent} bridgeMode={bridgeMode} />
  if (stage) return <FrozenExitApprove stage={stage} sent={sent} bridgeMode={bridgeMode} />

  const connect = !bridgeMode && (!l1.account || l1.wrongChain)
  return (
    <FrozenExitCard>
      <Eyebrow>{step(1)}</Eyebrow>
      <Title>Review your withdrawal</Title>
      <Lead>
        Everything moves at once. The gas is paid in ETH from your wallet. Large balances need more
        than one transfer.
      </Lead>
      <HowToSend />
      <FrozenWalletRoute
        bridgeMode={bridgeMode}
        wallet={<ExitWalletRow l1={l1} chainName={config.l1Chain.name} />}
        destination={destination}
        onDestination={setDestination}
        to={to}
        screening={screening}
        amount={
          !portalFrozen
            ? "Waiting for network"
            : summary
            ? usdAtomicFloor(summary.refundable)
            : scanFailed
            ? "Couldn't find your funds"
            : "Finding your funds…"
        }
        summary={summary}
      />
      {sent && (
        <>
          <p className="ww-sheet__note">
            {usdAtomicFloor(sent.refunded)} already sent. Withdraw again to send the rest.
          </p>
          <HashRows hashes={sent.hashes} />
        </>
      )}
      {scanFailed ? (
        <PrimaryGradientButton
          title="Try again"
          onClick={() => setScan((n) => n + 1)}
          style={{ width: "100%", height: 48 }}
        />
      ) : connect ? (
        <PrimaryGradientButton
          title={l1.account ? `Switch to ${config.l1Chain.name}` : "Connect your wallet"}
          isDisabled={l1.connecting}
          onClick={() => void (l1.account ? l1.switchNetwork() : l1.connect())}
          style={{ width: "100%", height: 48 }}
        />
      ) : (
        <PrimaryGradientButton
          title="Confirm withdrawal"
          isDisabled={!ready}
          onClick={() => void submit()}
          style={{ width: "100%", height: 48 }}
        />
      )}
      <TextButton onClick={home}>Back</TextButton>
    </FrozenExitCard>
  )
}

/** "How to send": the zk.money route is closed while the portal is frozen. */
export function HowToSend() {
  return (
    <div className="ww-frozen-exit__routes" role="radiogroup" aria-label="How to send">
      <span className="ww-frozen-exit__label">How to send</span>
      <div className="ww-frozen-exit__route" role="radio" aria-checked={false} aria-disabled>
        <b>
          Pay from zk.money <span className="ww-frozen-exit__tag">Private</span>
        </b>
        <span>Available after the upgrade</span>
      </div>
      <div className="ww-frozen-exit__route" role="radio" aria-checked data-selected>
        <b>
          Pay from your wallet <span className="ww-frozen-exit__tag">Public</span>
        </b>
        <span>Your wallet pays the gas and receives the funds.</span>
      </div>
    </div>
  )
}

/** The wallet route's recipient and figures. */
export function FrozenWalletRoute(props: {
  bridgeMode: boolean
  wallet: ReactNode
  destination: string
  onDestination: (value: string) => void
  to: Address | null
  screening: ReturnType<typeof useScreenedAddress>
  amount: string
  summary?: FrozenExitSummary
}) {
  const { bridgeMode, destination, to, screening, summary } = props
  return (
    <>
      <div className="ww-frozen-exit__to">
        <span className="ww-frozen-exit__label">Withdraw to</span>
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
          props.wallet
        )}
        <span className="ww-frozen-exit__hint">
          {bridgeMode
            ? "Approve with this account in your browser. Funds return to the wallet that pays."
            : "Funds return to the wallet that pays."}
        </span>
      </div>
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
        <ConfirmationSheetDetailRow label="Amount to send" value={props.amount} />
        {!!summary?.waiting && (
          <ConfirmationSheetDetailRow
            label="Not yet withdrawable"
            value={usdAtomicFloor(summary.waiting)}
          />
        )}
        <ConfirmationSheetDetailRow label="Network fee" value="Gas in ETH, from your wallet" />
        {summary && (
          <ConfirmationSheetDetailRow
            label="You'll receive"
            value={usdAtomicFloor(summary.refundable)}
          />
        )}
      </div>
      <Banner
        tone="error"
        title="This cannot be undone"
        body="Funds leave zk.money for good once sent."
      />
    </>
  )
}

export function FrozenExitPreparing({
  sent,
  bridgeMode,
}: {
  sent?: FrozenExitSent
  bridgeMode: boolean
}) {
  return (
    <FrozenExitCard>
      <Banner
        tone="warning"
        title="Keep zk.money open"
        body="Leaving now restarts the withdrawal."
      />
      <Spinner size={40} />
      <Eyebrow>{step(2)}</Eyebrow>
      <Title>Preparing your withdrawal</Title>
      <Lead>
        We are building your proof on this device.{" "}
        {sent ? `${usdAtomicFloor(sent.refunded)} sent so far.` : "Nothing has moved yet."}
      </Lead>
      <p className="ww-sheet__note">
        Next, you approve the transfer in {bridgeMode ? "your browser" : "your wallet"}.
      </p>
    </FrozenExitCard>
  )
}

export function FrozenExitApprove({
  stage,
  sent,
  bridgeMode,
}: {
  stage: L1ExitStage
  sent?: FrozenExitSent
  bridgeMode: boolean
}) {
  const where = bridgeMode ? "your browser" : "your wallet"
  const confirming = stage === "confirming"
  return (
    <FrozenExitCard>
      <Eyebrow>{step(3)}</Eyebrow>
      <Title>{`Approve the transfer in ${where}`}</Title>
      <Lead>Approve the transfer in {where}. Waiting for Ethereum confirmation.</Lead>
      <ol className="ww-frozen-exit__box ww-frozen-exit__steps">
        <Step state="done" label="Proof ready" />
        <Step state={confirming ? "done" : "active"} label={`Approve in ${where}`} />
        <Step state={confirming ? "active" : "todo"} label="Confirmed on Ethereum" />
      </ol>
      {sent && <p className="ww-sheet__note">{usdAtomicFloor(sent.refunded)} sent so far.</p>}
      <p className="ww-sheet__note">Keep zk.money open until funds are sent.</p>
    </FrozenExitCard>
  )
}

export function FrozenExitDoneCard({
  done,
  onClose,
}: {
  done: FrozenExitDone
  onClose: () => void
}) {
  const url = done.hashes.length === 1 ? l1TxUrl(done.hashes[0]) : undefined
  return (
    <FrozenExitCard>
      <DoubleCheckIcon size={40} />
      <Title>{`${usdAtomicFloor(done.refunded)} withdrawn`}</Title>
      <Lead>
        Sent to {shortL1Addr(done.to)}.
        {done.left > 0n &&
          ` ${usdAtomicFloor(done.left)} can't be withdrawn yet. Come back later to withdraw it.`}
      </Lead>
      <div className="ww-frozen-exit__box ww-frozen-exit__address">
        <span>To</span>
        <code>{done.to}</code>
      </div>
      {url ? (
        <PrimaryGradientButton
          title="View transaction"
          onClick={() => window.open(url, "_blank", "noopener")}
          style={{ width: "100%", height: 48 }}
        />
      ) : (
        <HashRows hashes={done.hashes} />
      )}
      <TextButton onClick={onClose}>Close</TextButton>
    </FrozenExitCard>
  )
}

function FrozenExitCard({ children }: { children: ReactNode }) {
  return (
    <div className="ww-panel ww-deposit ww-withdraw" data-testid="frozen-exit">
      <div className="ww-deposit__stealth">
        <div className="ww-deposit__fields ww-frozen-exit">{children}</div>
      </div>
    </div>
  )
}

const Eyebrow = ({ children }: { children: ReactNode }) => (
  <span className="ww-frozen-exit__eyebrow">{children}</span>
)

const Title = ({ children }: { children: string }) => (
  <GradientText size={28} weight={700}>
    {children}
  </GradientText>
)

const Lead = ({ children }: { children: ReactNode }) => (
  <p className="ww-frozen-exit__lead">{children}</p>
)

const TextButton = ({ children, onClick }: { children: string; onClick: () => void }) => (
  <button type="button" className="zkm-btn-reset ww-frozen-exit__back" onClick={onClick}>
    {children}
  </button>
)

const HashRows = ({ hashes }: { hashes: Hex[] }) => (
  <>
    {hashes.map((hash) => (
      <HashRow key={hash} label="Transaction ID" hash={hash} url={l1TxUrl(hash)} />
    ))}
  </>
)

function Banner({ tone, title, body }: { tone: "warning" | "error"; title: string; body: string }) {
  return (
    <div className="ww-withdraw__warning" data-tone={tone} role="note">
      <span className="ww-withdraw__warning-head">
        <Icon name="shield-exclamation" size={16} />
        {title}
      </span>
      <div className="ww-withdraw__warning-body">
        <p>{body}</p>
      </div>
    </div>
  )
}

function Step({ state, label }: { state: "done" | "active" | "todo"; label: string }) {
  return (
    <li className="ww-frozen-exit__step" data-state={state}>
      {state === "done" ? (
        <Icon name="check" size={16} />
      ) : state === "active" ? (
        <Spinner size={16} />
      ) : (
        <span className="ww-frozen-exit__dot" />
      )}
      {label}
    </li>
  )
}
