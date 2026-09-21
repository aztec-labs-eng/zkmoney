import { useEffect, useReducer, useSyncExternalStore } from "react"
import { useNavigate } from "react-router-dom"
import type { Address } from "viem"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { useDepositAdmission } from "../identity/admission"
import { RegistrationSheet } from "./RegistrationSheet"
import { fundingAssetsLabel } from "./steps/DepositTermsRows"
import { awaitingDepositKey, awaitingDepositRecord } from "./SecureNameNoticeCard"
import { registrationRecoveryNeeded, useRegistrationRefunded } from "./registrationQuoteRecovery"
import {
  depositChainLabel,
  signedRegistrationAmounts,
  termsUnpriced,
  useDepositSkim,
  useRegistrationAmounts,
  useRegistrationTerms,
  useSweepDeductions,
} from "./registrationTerms"
import { useDepositWatch } from "./useDepositWatch"
import {
  getPendingStore,
  registrationSwept,
  useRegistrationPublishStalled,
} from "./webRegistration"
import {
  activationPromptDismissed,
  closeActivationPrompt,
  openActivationPrompt,
  useActivationPromptOpen,
} from "./activationPrompt"

const CLOCK_MS = 60_000

/** The active wallet's registration still waiting for its deposit, live from the record store. */
export function useAwaitingDepositRecord(): PendingRegistrationRecord | null {
  const key = useSyncExternalStore(
    (onChange) => getPendingStore().onListChanged(onChange),
    awaitingDepositKey,
  )
  return key === null ? null : awaitingDepositRecord()
}

export function RegistrationDepositPrompt() {
  const navigate = useNavigate()
  const config = getConfig()
  const record = useAwaitingDepositRecord()
  const open = useActivationPromptOpen()
  // Asked once per tab and record: the moment the name is waiting, unless this tab already said later.
  useEffect(() => {
    if (record && !activationPromptDismissed(record)) openActivationPrompt()
  }, [record?.account])
  const onClose = () => closeActivationPrompt(record)
  const terms = useRegistrationTerms(record?.account, record?.tag)
  const amounts = useRegistrationAmounts(config, record !== null)
  const sweepDeductions = useSweepDeductions(config, record?.depositToken, record !== null && open)
  const received = useDepositWatch(
    config,
    record && open
      ? { token: record.depositToken as Address, address: record.sipaAddress as Address }
      : null,
  )
  // The same recovery rule as the Home hero and the pending step: an earned registration whose
  // address something reached under a quote the earned price cannot use is recovered, never topped up.
  const depositAdmitted = useDepositAdmission(record)
  const refunded = useRegistrationRefunded(record)
  const sweepFee = useDepositSkim(config, record !== null && open)
  const publishStalled = useRegistrationPublishStalled(record)
  // The deadline is checked against the clock as read on this render, so a sheet reopened after
  // the reservation lapsed never offers the address; the interval only keeps an open sheet current.
  const [, tick] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (!record || !open) return
    const timer = setInterval(tick, CLOCK_MS)
    return () => clearInterval(timer)
  }, [record, open])
  if (!record || !open) return null
  const nowMs = Date.now()

  const feeWaived = !termsUnpriced(terms) && terms?.feeWaived === true
  const signed = signedRegistrationAmounts(terms)
  const fee = signed?.fee ?? amounts.fee
  const minimum = signed?.minimum ?? amounts.minimum
  const deadline = terms?.deadline && terms.deadline > 0 ? terms.deadline : undefined
  // A swept deposit is past its deadline and its publication: the sweep is what registers the name.
  const swept = registrationSwept(record)
  const expired = !swept && deadline !== undefined && nowMs > deadline * 1000
  const wrongChain = record.l1ChainId !== config.l1ChainId
  const recovery = registrationRecoveryNeeded(
    record,
    terms,
    { depositAdmitted, refunded, reached: received > 0n || record.fundedAt !== undefined },
    sweepFee || undefined,
  )
  // An unpublished address is not asked for: the pending step's retry publishes it first.
  const stalled = publishStalled && !swept && !wrongChain && !recovery && !expired
  const claimPage = () => navigate(`/claim/${record.tag}`)
  const recoveryPage = () => navigate(`/claim/${record.tag}?recovery=1`)

  const note = wrongChain
    ? "This claim was started on a different network. Open the wallet on that network to finish it."
    : recovery
    ? refunded
      ? "The original deposit was recovered. Request a new address at the earned price. Do not send more to the old address."
      : "The old deposit address cannot use the earned price. Recover its funds before requesting a new address. Do not send more to it."
    : expired
    ? `Your reservation for @${record.tag} ended. Register it again if it is still available.`
    : stalled
    ? "Your deposit address was not published, so a deposit cannot be processed yet. Check on the registration to try again."
    : undefined

  return (
    <RegistrationSheet
      variant="wallet"
      tag={record.tag}
      title={recovery && !wrongChain ? "Registration needs recovery" : "Activate account"}
      deadline={expired ? undefined : deadline}
      note={note}
      onClose={onClose}
      payment={
        wrongChain || recovery || expired || stalled
          ? undefined
          : {
              address: record.sipaAddress as Address,
              token: record.depositToken as Address,
              chainId: record.l1ChainId,
              chainLabel: depositChainLabel(config),
              minimum,
              fee,
              fpcCut: sweepDeductions?.fpcCut,
              free: feeWaived,
              tokenSymbol: WALLET_TOKEN_SYMBOL,
              fundingAssets: fundingAssetsLabel(config.network),
              tokenDecimals: tokenDecimalsForNetwork(config.network),
              received,
              // The machine holds the deposit, at the address or already swept: the address it
              // was sent to is not offered again, whatever its balance reads now.
              funded: record.fundedAt !== undefined || swept,
            }
      }
      actions={
        <div className="ww-deposit-actions">
          {recovery && !wrongChain && (
            <PrimaryGradientButton
              title={refunded ? "Request a new address" : "Recover deposit"}
              onClick={recoveryPage}
            />
          )}
          {expired && !recovery && !wrongChain && (
            <PrimaryGradientButton title={`Register @${record.tag} again`} onClick={claimPage} />
          )}
          {stalled && <PrimaryGradientButton title="Check registration" onClick={claimPage} />}
          <button
            type="button"
            className="zkm-btn-reset ww-deposit-actions__link"
            data-testid="deposit-prompt-later"
            onClick={onClose}
          >
            Later
          </button>
        </div>
      }
    />
  )
}
