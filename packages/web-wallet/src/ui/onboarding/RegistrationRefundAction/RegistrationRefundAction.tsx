import { useState } from "react"
import {
  type PendingRegistrationRecord,
  type SipaDeposit,
  WalletError,
  serviceStatus,
  type OnboardingKeys,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import { errorMessage } from "../../../errors/catalog"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { DepositExitModal } from "../../deposit/DepositExitModal/DepositExitModal"
import {
  isGateCancelled,
  openCeremonyGate,
} from "@obsidion/wallet-features/flows/identity/ceremonyGate"
import { GateStep } from "../../identity/PhoneSteps"
import { PasskeyRefusal, type RefusalState } from "../../identity/PasskeyRefusal"
import { isPasskeyCancelled, isPasskeyPolicyError } from "@obsidion/passkey-web"
import { reusePasskeyAccount } from "@obsidion/wallet-features/flows/identity/passkeyAccount"
import { openScreenAttempt } from "@obsidion/wallet-features/flows/identity/screenAttempt"
import { reloadIfSessionSwitched } from "../../../session/sessionReload"
import { useRegistrationRefunded } from "@obsidion/wallet-features/flows/registration/useRegistrationRefunded"
import { retiredRestart } from "@obsidion/wallet-features/flows/registration/registrationSurfaces"
import { askedTotal } from "../../../app/askRules"
import { formatDepositDue } from "@obsidion/wallet-features/registration/depositAmounts"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../parts/useScreenFlow"
import copy from "@obsidion/wallet-features/onboarding/RegistrationRefundAction/RegistrationRefundAction.copy"
import { fmt } from "../../../lib/fmt"

/**
 * The way off an address the earned quote cannot use, or a `retired` one a redeploy left behind. A
 * funded one is recovered first, then restarted; an `unfunded` one (nothing ever reached it) is
 * replaced outright. One that `holdsFunds` again is recovered again, whatever was refunded before.
 */
export function RegistrationRefundAction({
  record,
  onRestart,
  unfunded = false,
  holdsFunds = false,
  retired = false,
}: {
  record: PendingRegistrationRecord
  onRestart: (keys: OnboardingKeys) => Promise<void>
  unfunded?: boolean
  /** The live registration-token balance is not zero. */
  holdsFunds?: boolean
  /** The live controller no longer sweeps the address: nothing at any price registers there. */
  retired?: boolean
}) {
  const session = useSession()
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const ceremony = useScreenFlow(session, (latest) => openCeremonyGate(latest))
  const { gate, cancel } = ceremony
  const state = useStore(ceremony.state)
  const recovered = useRegistrationRefunded(session, record)
  const restart = !holdsFunds && (recovered || unfunded)
  const earnedAsk = formatDepositDue(
    askedTotal("earned_tag"),
    tokenDecimalsForNetwork(session.page.config.network),
  )
  useScreenFlow({ cancel }, (latest) => openScreenAttempt(latest))
  const [deposit, setDeposit] = useState<SipaDeposit>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [refusal, setRefusal] = useState<RefusalState>()
  const run = async () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    setRefusal(undefined)
    try {
      if (!walletBuilt) throw new WalletError("wallet.notReady")
      const obsidionWallet = await session.wallet.ready()
      const keys = await reusePasskeyAccount(
        obsidionWallet,
        session.page.signInDeps(session),
        record.l2Address,
        undefined,
        gate,
      )
      if (reloadIfSessionSwitched(session, record.l2Address)) return
      if (restart) await onRestart(keys)
      else setDeposit(await session.registrationRecovery.prepare(record, obsidionWallet.networkId))
    } catch (err) {
      if (isGateCancelled(err) || isPasskeyCancelled(err)) return
      if (isPasskeyPolicyError(err)) setRefusal({ name: err.name, message: errorMessage(err) })
      else setError(errorCopy(err) ?? copy.failed)
    } finally {
      setBusy(false)
    }
  }
  if (deposit)
    return (
      <DepositExitModal
        record={deposit}
        reason={retired ? "unsweepable" : "registration-quote"}
        canSweep={false}
        onClose={() => setDeposit(undefined)}
      />
    )
  if (state.kind === "awaiting-action") return <GateStep state={state} onCancel={cancel} />
  return (
    <section aria-label={copy.label}>
      <p>
        {retired
          ? restart
            ? retiredRestart(record) === "manual"
              ? copy.retired.restartManual
              : copy.retired.restart
            : copy.retired.recover
          : unfunded
          ? fmt(copy.unfunded, { price: earnedAsk })
          : restart
          ? fmt(copy.restart, { price: earnedAsk })
          : fmt(copy.recover, { price: earnedAsk })}
      </p>
      {refusal ? (
        <PasskeyRefusal error={refusal} onRetry={() => void run()} />
      ) : (
        <PrimaryGradientButton
          title={
            busy
              ? copy.preparing
              : restart
              ? retired
                ? copy.retired.register
                : copy.register
              : copy.recoverAction
          }
          isDisabled={busy}
          onClick={() => void run()}
        />
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
