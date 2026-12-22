import { useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import { currentDevicePosture, PHONE_STEPS_COPY } from "@obsidion/passkey-web"
import { PrimaryGradientButton, TopNavIconButton, TextLink } from "@obsidion/web-ds"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import { fmt } from "../../../lib/fmt"
import { hasOpeningBreadcrumb } from "../../../platform/auth/WebPasskeyIdentityMap"
import { useSession } from "../../../session/session"
import { EndpointsModal } from "../../parts/EndpointsModal"
import { EndpointsHold } from "../EndpointsHold/EndpointsHold"
import { useNextRoute } from "../../parts/hooks"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { openCeremonyGate } from "@obsidion/wallet-features/flows/identity/ceremonyGate"
import { InAppBrowserNotice } from "../../identity/InAppBrowserNotice"
import { walletInAppUpFront } from "../../../platform/auth/inAppUpFront"
import { IosFloorNotice } from "../../identity/IosFloorNotice"
import { PasskeyRefusal, promptCauses } from "../../identity/PasskeyRefusal"
import {
  cardKey,
  GRANTED_REGISTRATION,
  PASSKEY_NOT_OFFERED,
  PASSKEY_NOT_ON_DEVICE,
} from "@obsidion/front-core"
import { GateStep } from "../../identity/PhoneSteps"
import { hasConnectStash } from "@obsidion/wallet-features/connectStash"
import { peekClaimStash } from "@obsidion/front-core"
import { tabStash } from "../../../platform/storage/tabStash"
import { InvitationChrome } from "../InvitationChrome"
import { OnboardingSpinnerBody } from "../OnboardingCard"
import { ConfirmTagModal } from "../steps/ConfirmTagModal/ConfirmTagModal"
import { CreateWalletStep } from "../steps/CreateWalletStep/CreateWalletStep"
import copy from "@obsidion/wallet-features/onboarding/EnterAppScreen/EnterAppScreen.copy"
import styles from "./EnterAppScreen.module.css"
import { openSignInFlow } from "@obsidion/wallet-features/flows/onboarding/signInFlow"
import { askRules } from "../../../app/askRules"
import type { ConfirmError } from "@obsidion/wallet-features/flows/onboarding/signInTransition"

const NO_WALLET = "passkey.noWallet"

function confirmErrorText(error: ConfirmError): string {
  if (error.kind === "notReserved") return fmt(copy.tagNotReserved, { tag: error.tag })
  if (error.kind === "finishFailed") return copy.finishFailed
  const message = errorCopy(error.error)
  return message ? fmt(copy.tagUnmatchedDetail, { message }) : copy.tagUnmatched
}

export function EnterAppScreen() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const nextRoute = useNextRoute()
  const opened = useSession()
  const { device, page } = opened
  const ceremony = useScreenFlow(opened, (latest) =>
    openCeremonyGate(latest, { holdsSignIn: false }),
  )
  const { gate, cancel: cancelGate } = ceremony
  const gateState = useStore(ceremony.state)
  const flow = useScreenFlow(
    { navigate, params, nextRoute, gate: { gate, cancel: cancelGate } },
    (latest) =>
      openSignInFlow(
        {
          session: opened,
          signIn: opened.page.signInDeps(opened),
          origin: location.origin,
          rules: askRules,
          dev: import.meta.env.DEV,
        },
        latest,
      ),
  )
  const s = useStore(flow.state)
  const { refusal, confirming, reserved, shown: start, busy } = s
  const claimPending = !!peekClaimStash(tabStash)
  const connectPending = hasConnectStash(tabStash)
  const [endpointsOpen, setEndpointsOpen] = useState(false)
  const { back, cancel: cancelSignIn, continueSignup, showPasskeys } = flow

  const pill = (label: string, testId: string, onClick: () => void) => (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-invite-pill"
      data-testid={testId}
      onClick={onClick}
    >
      {label}
    </button>
  )

  const resuming = !!refusal && cardKey(refusal) === GRANTED_REGISTRATION

  if (refusal && !confirming) {
    const key = cardKey(refusal)
    const notOffered = key === PASSKEY_NOT_OFFERED
    const laptop = currentDevicePosture() === "laptop"
    const wrongKey =
      "code" in refusal &&
      refusal.code === "passkey.storedAddressMismatch" &&
      refusal.data?.verdict === "wrong-key"
    const resumeTag = refusal.resumeTag
    const causes =
      (notOffered && !laptop) || key === PASSKEY_NOT_ON_DEVICE
        ? promptCauses(currentDevicePosture())
        : undefined
    const plainExits = !resumeTag && !resuming && !refusal.committed && !refusal.probeCommitted
    const noWallet = plainExits && key === NO_WALLET
    const retryable = flow.retryable(refusal)
    return (
      <InvitationChrome landing page={page}>
        <div className={styles.sheet}>
          {plainExits && (
            <div className={styles.close}>
              <TopNavIconButton
                variant="sheet"
                icon="x"
                ariaLabel={copy.cancel}
                testId="enter-cancel"
                onClick={cancelSignIn}
              />
            </div>
          )}
          <IosFloorNotice />
          <PasskeyRefusal
            error={refusal}
            onRetry={retryable ? flow.rerun : undefined}
            busy={busy}
            causes={causes}
            reportContext="enter"
            primary={
              refusal.macPhone
                ? {
                    title: PHONE_STEPS_COPY.noPhone.back,
                    onClick: flow.usePhone,
                    testId: "enter-phone",
                  }
                : wrongKey
                ? { title: copy.showPasskeys, onClick: showPasskeys, testId: "enter-show-passkeys" }
                : key === "passkey.setUnread"
                ? { title: copy.typeTag, onClick: back, testId: "enter-type-tag" }
                : resumeTag
                ? {
                    title: copy.continueSignup,
                    onClick: () => flow.resume(resumeTag),
                    testId: "enter-continue",
                  }
                : noWallet
                ? { title: copy.showPasskeys, onClick: showPasskeys, testId: "enter-show-passkeys" }
                : undefined
            }
            testId="enter-refused"
            retryTestId="enter-retry"
            exits={
              resumeTag ? (
                pill(copy.back, "enter-back", back)
              ) : resuming ? (
                <>
                  {pill(copy.continueSignup, "enter-continue", () => flow.resume())}
                  {pill(copy.showPasskeys, "enter-show-passkeys", showPasskeys)}
                  {pill(copy.cancel, "enter-cancel", cancelSignIn)}
                </>
              ) : refusal.committed ? (
                <>
                  {pill(copy.continueSignup, "enter-continue", continueSignup)}
                  {pill(copy.cancel, "enter-cancel", cancelSignIn)}
                </>
              ) : refusal.probeCommitted ? (
                pill(copy.cancel, "enter-cancel", cancelSignIn)
              ) : (
                <>
                  {refusal.macPhone && (
                    <PrimaryGradientButton
                      title={copy.showPasskeys}
                      buttonStyle="secondary"
                      testId="enter-show-passkeys"
                      onClick={showPasskeys}
                    />
                  )}
                  <TextLink testId="enter-back" onClick={back} inline className={styles.otherTag}>
                    {noWallet ? copy.otherTag : copy.back}
                  </TextLink>
                </>
              )
            }
          />
        </div>
      </InvitationChrome>
    )
  }

  const backdrop = (
    <CreateWalletStep
      busy={false}
      returning={hasOpeningBreadcrumb(device.get().passkeyMap, page.config.rpId)}
      onCreate={() => {}}
      onLogIn={() => {}}
    />
  )
  if (gateState.kind === "awaiting-action" && !confirming) {
    return (
      <InvitationChrome landing page={page}>
        <EndpointsHold holds={page.endpointHolds} />
        <div className={styles.sheet}>
          <GateStep state={gateState} onCancel={cancelSignIn} cancelLabel={copy.cancel} />
        </div>
      </InvitationChrome>
    )
  }
  const inAppMode =
    start && !confirming ? walletInAppUpFront(device.get(), page.config.rpId) : undefined
  if (inAppMode) {
    return (
      <InvitationChrome landing page={page}>
        <div className={styles.sheet}>
          <InAppBrowserNotice
            mode={inAppMode}
            reportContext="enter"
            testId="enter-in-app-notice"
            exits={pill(copy.cancel, "enter-cancel", cancelSignIn)}
          />
        </div>
      </InvitationChrome>
    )
  }
  if (start && !confirming) {
    const { candidates, keyed } = flow.remembered()
    const row = s.row
    const found = s.found
    return (
      <InvitationChrome bare landing page={page}>
        {backdrop}
        <>
          <ConfirmTagModal
            start={{
              candidates,
              onCandidate: flow.chooseAccount,
              keyed,
              rowKeys: row && {
                credentialId: row.account.credentialId,
                choices: row.options,
                reading: row.reading,
                failed: row.failed,
              },
              onRowKey: flow.chooseRowKey,
              onRowKeysAgain: flow.rowAgain,
              tagKeys: found?.keys,
              onTagKey: flow.chooseTagKey,
              value: s.typed,
              onTagChange: flow.tagChanged,
              onDifferentPasskey: flow.differentPasskey,
              submitReady: flow.submitReady(),
              resolving: s.resolving,
              slow: s.slow,
              prepared: s.prepared,
              onPrepareAgain: flow.prepare,
              notice: s.notice,
              chooserFirst: params.get("choose") === "1" || s.notice?.kind === "reserved",
              busy,
              onEndpoints: () => setEndpointsOpen(true),
            }}
            onConfirm={flow.login}
            onShowPasskeys={showPasskeys}
            onClose={cancelSignIn}
          />
          {endpointsOpen && (
            <EndpointsModal
              session={opened}
              config={page.config}
              onClose={() => setEndpointsOpen(false)}
            />
          )}
        </>
      </InvitationChrome>
    )
  }
  if (!confirming) {
    return (
      <InvitationChrome landing page={page}>
        <EndpointsHold holds={page.endpointHolds} />
        <div className={styles.sheet}>
          <div className="ww-invite-spinner" data-testid="enter-passkey">
            <IosFloorNotice />
            {claimPending && <p className="ww-paylink-summary__caption">{copy.paymentWaiting}</p>}
            {connectPending && <p className="ww-paylink-summary__caption">{copy.connectWaiting}</p>}
            <OnboardingSpinnerBody
              label={s.prompted ? copy.signingInPasskey : copy.signingIn}
              cancelLabel={copy.cancel}
              onCancel={cancelSignIn}
            />
          </div>
        </div>
      </InvitationChrome>
    )
  }
  return (
    <InvitationChrome bare landing page={page}>
      {backdrop}
      <>
        <ConfirmTagModal
          key={reserved ? "reserved" : "claimed"}
          initialHandle={reserved ? reserved.tag : s.selectedTag}
          submitTitle={reserved ? copy.continueSignup : undefined}
          error={s.confirmError && confirmErrorText(s.confirmError)}
          onConfirm={flow.confirm}
          onBack={back}
          onClose={reserved ? continueSignup : cancelSignIn}
        />
      </>
    </InvitationChrome>
  )
}
