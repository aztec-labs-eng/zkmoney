import { useEffect, useState, useSyncExternalStore } from "react"
import { useNavigate } from "react-router-dom"
import type { Address } from "viem"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { RegistrationSheet } from "./RegistrationSheet"
import { fundingAssetsLabel } from "./steps/DepositTermsRows"
import { awaitingDepositRecord } from "./SecureNameNoticeCard"
import {
  depositChainLabel,
  signedRegistrationAmounts,
  termsUnpriced,
  useRegistrationAmounts,
  useRegistrationTerms,
  useSweepDeductions,
} from "./registrationTerms"
import { useDepositWatch } from "./useDepositWatch"
import { getPendingStore } from "./webRegistration"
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
    () => {
      const current = getPendingStore().current()
      return current ? `${current.account}:${current.phase}:${current.broadcast}` : null
    },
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
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    if (!record || !open) return
    const timer = setInterval(() => setNowMs(Date.now()), CLOCK_MS)
    return () => clearInterval(timer)
  }, [record, open])
  if (!record || !open) return null

  const feeWaived = !termsUnpriced(terms) && terms?.feeWaived === true
  const signed = signedRegistrationAmounts(terms)
  const fee = signed?.fee ?? amounts.fee
  const minimum = signed?.minimum ?? amounts.minimum
  const deadline = terms?.deadline && terms.deadline > 0 ? terms.deadline : undefined
  const expired = deadline !== undefined && nowMs > deadline * 1000
  const wrongChain = record.l1ChainId !== config.l1ChainId
  const claimPage = () => navigate(`/claim/${record.tag}`)

  const note = wrongChain
    ? "This claim was started on a different network. Open the wallet on that network to finish it."
    : expired
    ? `Your reservation for @${record.tag} ended. Register it again if it is still available.`
    : undefined

  return (
    <RegistrationSheet
      variant="wallet"
      tag={record.tag}
      title="Activate account"
      deadline={expired ? undefined : deadline}
      note={note}
      onClose={onClose}
      payment={
        wrongChain || expired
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
            }
      }
      actions={
        <div className="ww-deposit-actions">
          {expired && !wrongChain && (
            <PrimaryGradientButton title={`Register @${record.tag} again`} onClick={claimPage} />
          )}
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
