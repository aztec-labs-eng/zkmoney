import { useEffect, useState } from "react"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  tagChangeQuote,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
  useScreener,
} from "@obsidion/front-core"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import {
  ConfirmationSheetDetailRow,
  GradientText,
  PrimaryGradientButton,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { Modal } from "../../ui/Modal"
import { usdFigure } from "../../ui/format"
import { useRegistrationSpeed } from "../paylink/registrationProverTip"
import { SpeedRow } from "../withdraw/speedChoice"
import { askedTotal } from "./registrationAsk"
import { useDepositSkim, useRegistrationSchedule, useSweepDeductions } from "./registrationTerms"
import { runTagChange } from "./runTagChange"
import { mintTagChangeAccount, type TagChangeRoute } from "./tagChange"
import { tagChangeRefusal, runTagChangeFunding } from "./tagChangeFunding"
import { reportTagChangeAbandoned, reportTagChangeConfirmed } from "./tagChangeFunnel"
import { carryEntitlements, switchToTagChangeAccount } from "./tagChangeSwitch"

const usd = (v: bigint | undefined) =>
  v === undefined ? "…" : usdFigure(formatUnits(v, DEFAULT_DECIMALS))

/**
 * Frame 8: what a tag change costs and where the balance goes, then the change itself. The quote
 * prices the deployment schedule; the batch burns against the claim's own.
 */
export function TagChangeConfirmModal({
  from,
  to,
  route,
  onClose,
}: {
  from: string
  to: string
  route: TagChangeRoute
  onClose: () => void
}) {
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const screener = useScreener()
  const [balance, setBalance] = useState<bigint>()
  const [refusal, setRefusal] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string>()
  const [error, setError] = useState<string>()

  const deps =
    obsidionWallet && obsidionAccount && tokenService && contractService
      ? {
          wallet: obsidionWallet,
          account: obsidionAccount,
          tokenService,
          contractService,
          screener,
        }
      : undefined

  useEffect(() => {
    if (!deps) return
    let live = true
    deps.tokenService
      .getBalance()
      .then((b) => live && setBalance(b))
      .catch((err) => console.warn("[tagChange] balance read failed", err))
    // Shown here, before any prompt.
    tagChangeRefusal(deps)
      .then((r) => live && setRefusal(r))
      .catch((err) => console.warn("[tagChange] guard read failed", err))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once the services exist
  }, [!!deps])

  const sweepFee = useDepositSkim(config)
  const schedule = useRegistrationSchedule(config, true, 0, sweepFee) ?? undefined
  const deductions = useSweepDeductions(config, undefined, true)
  const cuts = deductions && { withdrawalCut: deductions.fpcCut, depositCut: deductions.fpcCut }
  const speed = useRegistrationSpeed({
    active: !busy,
    node: obsidionWallet?.node,
    noteAmount: balance,
    schedule,
    cuts,
    onCommit: () => {},
  })
  const proverTip = speed.proverTip
  const quote =
    balance !== undefined && schedule && cuts && sweepFee !== undefined && proverTip !== undefined
      ? tagChangeQuote(balance, schedule, cuts, proverTip, {
          ask: askedTotal(route === "pay" ? "standard" : "earned_tag"),
          sweepFee,
        })
      : undefined

  const later = () => {
    reportTagChangeAbandoned("confirm", "cancelled")
    onClose()
  }

  const change = async () => {
    if (!deps || !quote?.covers || proverTip === undefined || balance === undefined) return
    setBusy(true)
    setError(undefined)
    const confirmedAt = Date.now()
    reportTagChangeConfirmed(balance, DEFAULT_DECIMALS, speed.choice.speed)
    let minted = false
    try {
      const refused = await runTagChange(to, confirmedAt, {
        refusal: () => tagChangeRefusal(deps),
        mint: async () => {
          const account = await mintTagChangeAccount(
            to,
            route,
            deps.wallet,
            setStatus,
            route === "pay" ? undefined : carryEntitlements,
          )
          minted = true
          return account
        },
        fund: (account, accountSchedule) => {
          setStatus("Moving your balance...")
          return runTagChangeFunding(
            deps,
            {
              tag: to,
              account: account.keys.account,
              secretKey: account.keys.secretKey,
              sipaAddress: account.sipaAddress,
              schedule: accountSchedule,
            },
            proverTip,
            () => {},
          )
        },
        switchTo: (account) => {
          setStatus(`Switching to @${to}...`)
          return switchToTagChangeAccount(account, to, () => deps.wallet.pxe.stop())
        },
      })
      // Undefined: the page is leaving for the new account.
      if (!refused) return
      setRefusal(refused)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      // A second try would mint another passkey for a name this browser already holds.
      if (minted) setRefusal(`${message} @${to} is yours: sign in as @${to} to finish it.`)
      else if (!isPasskeyCancelled(err)) setError(message)
    }
    setBusy(false)
    setStatus(undefined)
  }

  return (
    <Modal
      variant="bare"
      className="ww-deposit-warning ww-deposit-sheet ww-tag-change"
      label={`Change to @${to}`}
      onClose={busy ? undefined : later}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={busy ? undefined : later} />
      </div>
      <GradientText size={24} weight={700}>
        Change to @{to}
      </GradientText>
      <div className="ww-deposit-terms">
        <ConfirmationSheetDetailRow label="From" value={`@${from}`} />
        <ConfirmationSheetDetailRow label="To" value={`@${to}`} />
        <ConfirmationSheetDetailRow label="Tag price" value={usd(quote?.rows.tagPrice)} />
        <SpeedRow choice={speed.choice} outcome={speed.outcome} />
        <ConfirmationSheetDetailRow label="Network fee" value={usd(quote?.rows.networkFee)} />
        <ConfirmationSheetDetailRow
          label={`Then sent to @${to}`}
          value={<strong>{usd(quote?.rows.thenSent)}</strong>}
        />
      </div>
      <p className="ww-tag-change__warning">
        Your contacts keep paying @{from} until you tell them. That account stays yours.
      </p>
      {quote?.covers === false && (
        <p className="ww-invite__error" role="alert">
          Your balance doesn't cover @{to}.
        </p>
      )}
      {(refusal ?? error) && (
        <p className="ww-invite__error" role="alert">
          {refusal ?? error}
        </p>
      )}
      <PrimaryGradientButton
        title={busy ? status ?? "Changing..." : "Change tag"}
        isDisabled={!deps || !quote?.covers || !!refusal}
        isLoading={busy}
        onClick={() => void change()}
      />
      <button
        type="button"
        className="zkm-btn-reset ww-deposit__link"
        disabled={busy}
        onClick={later}
      >
        Later
      </button>
    </Modal>
  )
}
