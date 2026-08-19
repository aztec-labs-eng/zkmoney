import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { GradientInitialAvatar, GradientText, Toast, TopNavIconButton } from "@obsidion/web-ds"
import { useConfigValue } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { loadWalletIdentity } from "../../features/identity/walletIdentity"
import { FeedbackModal } from "../../features/settings/FeedbackModal"
import { ReportBugModal } from "../../features/settings/ReportBugModal"
import {
  CopyRow,
  ExternalLinkRow,
  NavRow,
  SettingsPromoCard,
  SettingsSection,
  ToggleRow,
  ValueRow,
} from "../../features/settings/settingsRows"
import { FAQ_URL, FOLLOW_X_URL } from "../../features/settings/submit"
import { appVersion } from "../../lib/analytics"
import { shortAddr } from "../format"
import { useHideBalances } from "../prefs"
import { HomeScreen } from "./HomeScreen"

type SubModal = "feedback" | "bug" | null

/** Deployed builds bake the full commit SHA; show the short form the way a semver would show whole. */
const versionLabel = `V ${appVersion.length > 12 ? appVersion.slice(0, 7) : appVersion}`

/**
 * Settings: modal over Home. Identity block, the feedback promo card, then the General / Others /
 * Socials row groups and the live build version. The two sub-forms (Feedback, Report a bug) open
 * in place over it.
 */
export function SettingsScreen() {
  const navigate = useNavigate()
  const config = getConfig()
  const identity = loadWalletIdentity()
  const [hideBal, setHideBal] = useHideBalances()
  const { value: consent, setValue: setConsent } = useConfigValue("analyticsConsent")
  const [subModal, setSubModal] = useState<SubModal>(null)
  const [toast, setToast] = useState<string | null>(null)

  const close = () => navigate("/")

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (subModal) setSubModal(null)
        else navigate("/")
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [navigate, subModal])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 3_000)
    return () => clearTimeout(timer)
  }, [toast])

  const submitted = (message: string) => {
    setSubModal(null)
    setToast(message)
  }

  return (
    <>
      <HomeScreen />
      <div className="ww-modal-overlay" onClick={close}>
        <div
          className="ww-modal ww-settings-modal"
          role="dialog"
          aria-label="Settings"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="ww-settings-modal__header">
            <span className="zkm-type-title-md" style={{ color: "var(--text-primary)" }}>
              Settings
            </span>
            <TopNavIconButton icon="x" ariaLabel="Close" onClick={close} />
          </div>

          <div className="ww-settings-identity">
            <GradientInitialAvatar name={identity?.handle ?? "?"} size={64} ringed />
            <div className="ww-settings-identity__text">
              <GradientText gradient="title" size={22} weight={700}>
                @{identity?.handle ?? "unknown"}
              </GradientText>
              <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
                .zk.money
              </span>
            </div>
          </div>

          <SettingsPromoCard
            icon="chat-bubble"
            title="Help us improve zk.money"
            subtitle="How do you find the wallet?"
            onClick={() => setSubModal("feedback")}
            testId="settings-promo-feedback"
          />

          <SettingsSection title="General">
            <ToggleRow
              icon="eye-off"
              label="Hide balance"
              isOn={hideBal}
              onChange={setHideBal}
              testId="settings-row-hide-balance"
            />
            <ToggleRow
              icon="share"
              label="Share anonymous usage data"
              isOn={consent}
              onChange={(on) => void setConsent(on)}
              testId="settings-row-usage-data"
            />
            <CopyRow
              icon="at"
              label="Tag"
              value={identity ? `@${identity.handle}` : undefined}
              testId="settings-row-tag"
            />
            <CopyRow
              icon="wallet"
              label="L2 address"
              value={identity ? shortAddr(identity.address) : undefined}
              copyText={identity?.address}
              testId="settings-row-l2-address"
            />
            <ValueRow
              icon="link"
              label="Network"
              value={config.network}
              testId="settings-row-network"
            />
          </SettingsSection>

          <SettingsSection title="Others">
            <NavRow
              icon="bug"
              label="Report a bug"
              onClick={() => setSubModal("bug")}
              testId="settings-row-report-bug"
            />
            <ExternalLinkRow
              icon="info-circle"
              label="FAQs"
              href={FAQ_URL}
              testId="settings-row-faqs"
            />
          </SettingsSection>

          <SettingsSection title="Socials">
            <ExternalLinkRow
              icon="x-logo"
              label="Follow us on X"
              href={FOLLOW_X_URL}
              testId="settings-row-follow-x"
            />
          </SettingsSection>

          <span className="ww-settings-version zkm-type-caption" data-testid="settings-version">
            {versionLabel}
          </span>
        </div>
      </div>

      {subModal === "feedback" && (
        <FeedbackModal
          onClose={() => setSubModal(null)}
          onSubmitted={() => submitted("Feedback sent — thank you!")}
        />
      )}
      {subModal === "bug" && (
        <ReportBugModal
          onClose={() => setSubModal(null)}
          onSubmitted={() => submitted("Bug report sent — thank you!")}
        />
      )}
      {toast && (
        <div className="ww-settings-toast">
          <Toast kind="success" message={toast} onDismiss={() => setToast(null)} />
        </div>
      )}
    </>
  )
}
