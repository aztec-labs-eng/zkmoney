/**
 * Withdraw while an old version holds the account's funds: one press refunds all of them to the
 * connected Ethereum wallet, which sends each refund and pays its gas. Funds on this version stay.
 */
import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { formatUnits } from "viem"
import { useBalance } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  DoubleCheckIcon,
  GradientText,
  PrimaryGradientButton,
  Spinner,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { isWalletRejection, useL1Wallet } from "../deposit/l1Wallet"
import { injectedWalletChannel } from "../deposit/sipaRecovery"
import { UpgradeKeepOpen } from "../migration/UpgradeIntro"
import {
  noteOldVersionWithdrawn,
  openOldVersionWithdrawals,
  useWithdrawableSources,
  type OldVersionWithdrawal,
} from "../migration/oldVersionWithdraw"
import { isFlowCancelled, runOperation } from "../operations/operations"
import { ExitWalletRow } from "./ExitWalletRow"

type Step =
  | { kind: "approving"; done: number; of: number }
  | { kind: "sending"; done: number; of: number }

const stepLabel = (step?: Step) =>
  !step || (step.kind === "approving" && step.done === step.of)
    ? "Preparing…"
    : step.kind === "approving"
    ? `Approve with your passkey (${step.done + 1} of ${step.of})`
    : `Confirm in your wallet (${step.done + 1} of ${step.of})`

export function OldVersionWithdrawScreen() {
  const config = getConfig()
  const navigate = useNavigate()
  const sources = useWithdrawableSources()
  const { walletBalance } = useBalance()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const desktop = isDesktopL1SubmitActive()
  const [withdrawals, setWithdrawals] = useState<OldVersionWithdrawal[]>()
  const [readFailed, setReadFailed] = useState(false)
  const [phase, setPhase] = useState<"form" | "working" | "done">("form")
  const [step, setStep] = useState<Step>()
  const [reads, setReads] = useState(0)
  // The sources the screen opened with: a scan after the withdrawal must not reset it.
  const read = useRef(sources)

  useEffect(() => {
    let cancelled = false
    void openOldVersionWithdrawals(read.current)
      .then((next) => !cancelled && setWithdrawals(next))
      .catch((error) => {
        console.warn("[withdraw] old version read failed:", error)
        if (!cancelled) setReadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [reads])
  // Read again once the user leaves: before that, the gate would replace this screen.
  useEffect(() => {
    if (phase === "done") return noteOldVersionWithdrawn
  }, [phase])

  const amounts = withdrawals?.filter((w) => w.amount > 0n) ?? []
  const transactions = amounts.reduce((sum, w) => sum + w.transactions, 0)
  const ready = !desktop && !!l1.account && !l1.wrongChain && amounts.length > 0

  const submit = async () => {
    setPhase("working")
    setStep(undefined)
    let sent = 0
    try {
      await runOperation(
        { operationId: crypto.randomUUID(), flow: "withdraw", summary: "Withdraw old version" },
        async () => {
          const channel = await injectedWalletChannel(config, { from: l1.account ?? undefined })
          for (const w of amounts)
            await w.withdraw(channel, {
              onApproval: (done, of) => of && setStep({ kind: "approving", done, of }),
              onSend: () => setStep({ kind: "sending", done: sent++, of: transactions }),
            })
        },
      )
      setPhase("done")
    } catch (error) {
      setPhase("form")
      // Show what is left after the refunds that went out.
      if (sent) {
        setWithdrawals(undefined)
        setReads((n) => n + 1)
        noteOldVersionWithdrawn()
      }
      if (isFlowCancelled(error) || isWalletRejection(error)) return
      showReportableError(error, "withdraw:old-version", { title: "Withdrawal failed" })
    }
  }

  return (
    <div className="ww-panel ww-withdraw" data-testid="old-version-withdraw">
      <h2 className="ww-chat__head ww-invite-modal-title">
        <GradientText weight={700}>
          {phase === "done" ? "Funds withdrawn" : "Withdraw your funds"}
        </GradientText>
      </h2>
      <div className="ww-panel__scroll">
        <div className="ww-paymethods" style={{ gap: 16 }}>
          {phase === "form" && (
            <>
              <p className="ww-sheet__note" style={{ margin: 0 }}>
                Your funds are on the previous version of zk.money. Withdrawing sends all of them to
                your Ethereum wallet instead of upgrading them. Your wallet sends{" "}
                {transactions === 1 ? "one transaction" : `${transactions || "a few"} transactions`}{" "}
                and pays the gas.
              </p>
              {readFailed ? (
                <p role="alert" className="ww-sheet__note">
                  Couldn't read your funds on the previous version. Try again in a little while.
                </p>
              ) : !withdrawals ? (
                <Spinner size={20} />
              ) : (
                <div>
                  {amounts.map((w) => (
                    <ConfirmationSheetDetailRow
                      key={w.source.portal}
                      label="Amount"
                      value={`${formatUnits(w.amount, w.decimals)} ${w.symbol}`}
                    />
                  ))}
                  <ConfirmationSheetDetailRow label="Recipient" value="Your connected wallet" />
                </div>
              )}
              {Number(walletBalance) > 0 && (
                <p className="ww-sheet__note" data-testid="old-version-withdraw-current">
                  Your ${walletBalance} on this version stays in your wallet.
                </p>
              )}
              {desktop ? (
                <p role="alert" className="ww-sheet__note">
                  Open zk.money in your browser to withdraw these funds.
                </p>
              ) : (
                <ExitWalletRow l1={l1} chainName={config.l1Chain.name} />
              )}
              <PrimaryGradientButton
                title="Withdraw all"
                isDisabled={!ready}
                onClick={() => void submit()}
              />
            </>
          )}
          {phase === "working" && (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <Spinner size={20} />
                <span style={{ fontSize: 15 }}>{stepLabel(step)}</span>
              </div>
              <UpgradeKeepOpen />
            </>
          )}
          {phase === "done" && (
            <div style={{ textAlign: "center" }}>
              <DoubleCheckIcon size={40} />
              <p className="ww-sheet__note">Your funds were sent to your Ethereum wallet.</p>
              <PrimaryGradientButton title="Done" onClick={() => navigate("/")} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
