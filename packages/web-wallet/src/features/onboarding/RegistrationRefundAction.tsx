import { useEffect, useState, useSyncExternalStore } from "react"
import type { Address } from "viem"
import {
  SIPADepositStore,
  useAztecContext,
  type PendingRegistrationRecord,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { DepositExitModal } from "../deposit/DepositExitModal"
import { isGateCancelled, useCeremonyGate } from "../identity/ceremonyGate"
import { GateStep } from "../identity/PhoneSteps"
import { PasskeyRefusal, type RefusalState } from "../identity/PasskeyRefusal"
import { isPasskeyCancelled, isPasskeyPolicyError } from "@obsidion/passkey-web"
import { reusePasskeyAccount, type OnboardingKeys } from "./oxideOnboarding"
import { prepareRegistrationRefund } from "./registrationQuoteRecovery"

export function RegistrationRefundAction({
  record,
  onRestart,
}: {
  record: PendingRegistrationRecord
  onRestart: (keys: OnboardingKeys) => Promise<void>
}) {
  const { obsidionWallet } = useAztecContext()
  const { gate, state, cancel } = useCeremonyGate()
  const store = SIPADepositStore.get(webStorage)
  const recovered = useSyncExternalStore(
    (notify) => store.onListChanged(notify),
    () => {
      const deposit = store.get(record.sipaAddress as Address)
      return deposit?.phase === "recovered" && !!deposit.recoveryTxHash
    },
  )
  useEffect(() => {
    void store.load()
  }, [store])
  useEffect(() => cancel, [cancel])
  const [deposit, setDeposit] = useState<SIPADepositRecord>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [refusal, setRefusal] = useState<RefusalState>()
  const run = async () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    setRefusal(undefined)
    try {
      if (!obsidionWallet) throw new Error("The wallet is still starting. Try again in a moment.")
      const keys = await reusePasskeyAccount(obsidionWallet, record.l2Address, undefined, gate)
      if (recovered) await onRestart(keys)
      else setDeposit(await prepareRegistrationRefund(record, getConfig()))
    } catch (err) {
      if (isGateCancelled(err) || isPasskeyCancelled(err)) return
      if (isPasskeyPolicyError(err)) setRefusal({ name: err.name, message: err.message })
      else setError(err instanceof Error ? err.message : "Recovery could not continue. Try again.")
    } finally {
      setBusy(false)
    }
  }
  if (deposit)
    return (
      <DepositExitModal
        record={deposit}
        reason="registration-quote"
        canSweep={false}
        onClose={() => setDeposit(undefined)}
      />
    )
  if (state.kind === "awaiting-action") return <GateStep state={state} onCancel={cancel} />
  return (
    <section aria-label="Registration refund">
      <p>
        {recovered
          ? "Your deposit was recovered. Request a new address at the earned 5 DAI price, then fund that new address. Your wallet access is unchanged."
          : "This deposit cannot complete the old registration price. Recover it to your Ethereum wallet first, then register at the earned 5 DAI price. Do not send more to this address. Recovery requires ETH for gas."}
      </p>
      {refusal ? (
        <PasskeyRefusal error={refusal} onRetry={() => void run()} />
      ) : (
        <PrimaryGradientButton
          title={busy ? "Preparing…" : recovered ? "Register at earned price" : "Recover deposit"}
          isDisabled={busy}
          onClick={() => void run()}
        />
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
