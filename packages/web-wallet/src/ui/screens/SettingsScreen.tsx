import { leavePage } from "../../platform/storage/walletStorage"
import { useState, type ReactNode } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import {
  ComingSoonPill,
  FeatureCard,
  FeatureCardRow,
  GradientToggle,
  MenuList,
  MenuListRow,
  PageHeader,
  PillButton,
  ProtectionLevelText,
  Section as PageSection,
  SectionHeader,
  SegmentedControl,
  StatusBadge,
} from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { savePrefs, saveSetting } from "../../platform/storage/deviceKeys"
import type { Theme } from "../../platform/storage/theme"
import { backupPasskeySettingsEnabled } from "../../config/features"
// eslint-disable-next-line local/ui-session -- ZKM-1668
import { useSession } from "../../session/session"
import { appVersion } from "../../lib/analytics"
import { fmt } from "../../lib/fmt"
import { BugReportModal, FeedbackModal } from "../FeedbackModals"
import { ContractAddressesModal } from "../ContractAddressesModal"
import { PasskeysSheet } from "../PasskeysSheet/PasskeysSheet"
import protectionCopy from "../../features/identity/AccountProtection/AccountProtection.copy"
import { useBackupRotation } from "../../features/backupPasskey/backupRotations"
import { selectAddBadge } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import { useProtection } from "../../features/identity/useProtection"
import { allowanceRowValue } from "@obsidion/wallet-features/allowance/allowanceView"
import { useSponsoredAllowance } from "../../features/allowance/useSponsoredAllowance"
import { WalletAboutLimitsSheet } from "../../features/limits/AboutLimitsSheet"
import { EndpointsModal, customEndpointsLabel } from "../EndpointsModal"
import { StrandedRecoveryModal } from "../../features/deposit/recovery/StrandedRecoveryModal/StrandedRecoveryModal"
import { NON_CONTACT_REQUESTS_PATH } from "../../features/requests/nonContactView"
import { useNonContactRequests } from "../../features/requests/useNonContactRequests"
import { RESET_PATH } from "../ResetScreen"
import {
  ConfigProfileModal,
  FeaturesModal,
  featuresEditorLabel,
} from "../../dev/ConfigProfileModal"
import { useRegistrationTagChangeable } from "../../features/registration/openRegistration"
import { ChooseNameSheet } from "../../features/deposit/ChooseNameSheet/ChooseNameSheet"
import { claimChosenName } from "@obsidion/wallet-features/flows/onboarding/oxideOnboarding"
import { askRules } from "../../features/registration/askRules"
import { selectHistoryRow } from "@obsidion/wallet-features/flows/backupPasskey/accountHistory"
import { AccountHistorySheet } from "../../features/backupPasskey/AccountHistorySheet/AccountHistorySheet"
import historyCopy from "@obsidion/wallet-features/backupPasskey/AccountHistorySheet/AccountHistorySheet.copy"
import { shortAddr } from "../format"
import { usePhoneLayout } from "../usePhoneLayout"
import usageDataCopy from "../usageData.copy"
import copy from "./SettingsScreen.copy"
import styles from "./SettingsScreen.module.css"

// ponytail: hoist to config once a FAQ page exists.
/** The chosen-name claim under this build's asks. */
const claimName = claimChosenName(askRules)

const FAQ_URL = "https://docs.zk.money/docs/faq"
const X_URL = "https://x.com/zk_money"

const openExternal = (href: string) => () => window.open(href, "_blank", "noopener")

const THEMES = [
  { value: "light", label: copy.light, icon: "sun-line" },
  { value: "dark", label: copy.dark, icon: "moon", selectedIcon: "moon-fill" },
] as const satisfies readonly { value: Theme; label: string; icon: string; selectedIcon?: string }[]

function Section({
  title,
  badge,
  children,
}: {
  title: string
  badge?: string
  children: ReactNode
}) {
  return (
    <PageSection>
      <SectionHeader
        title={title}
        tone="muted"
        accessory={badge && <ComingSoonPill label={badge} />}
      />
      <MenuList ariaLabel={title} density="compact">
        {children}
      </MenuList>
    </PageSection>
  )
}

/** Settings: the feedback cards, then General, Security, Payment requests, Others, Socials and Advanced. */
export function SettingsScreen() {
  const navigate = useNavigate()
  const phone = usePhoneLayout()
  const { database, device, identity: entered, page } = useSession()
  const { config } = page
  const hideBal = useStore(device, (s) => s.hideBalances)
  const identity = useStore(entered).value
  const consent = useStore(device, (s) => s.analyticsConsent)
  const setConsent = (granted: boolean) => void saveSetting(database, "analyticsConsent", granted)
  const theme = useStore(page.theme.current)
  const nonContact = useNonContactRequests()
  const [modal, setModal] = useState<
    | "feedback"
    | "bug"
    | "contracts"
    | "allowance"
    | "limits"
    | "endpoints"
    | "recover"
    | "config"
    | "features"
    | "name"
    | "passkeys"
    | "history"
  >()
  // The bell's move entry lands here with the sheet to open, once per navigation.
  const location = useLocation()
  const routed = (location.state as { openAccountHistory?: string } | null)?.openAccountHistory
  const [openedFor, setOpenedFor] = useState<string>()
  if (routed && openedFor !== location.key) {
    setOpenedFor(location.key)
    setModal("history")
  }
  const tagChangeable = useRegistrationTagChangeable()
  const allowance = useSponsoredAllowance()
  const historyRow = useStore(useSession().accountHistory, selectHistoryRow)
  const addBadge = selectAddBadge(useBackupRotation())
  const protection = useProtection()
  const level = protection && protectionCopy.levels[protection.level]
  // A synced passkey names its manager under the label; any other level trails the row.
  const synced =
    !addBadge && level && protection.level === "good" && protection.manager
      ? fmt(copy.passkeysSynced, { manager: protection.manager, level })
      : undefined
  const configEditor = import.meta.env.VITE_CONFIG_EDITOR === "true"

  return (
    <div className={styles.page} data-testid="settings">
      <PageHeader title={copy.title} />
      <FeatureCardRow>
        <FeatureCard
          icon="hearts-fill"
          title={copy.feedback.title}
          body={copy.feedback.body}
          ariaLabel={copy.feedback.title}
          onClick={() => setModal("feedback")}
        />
        <FeatureCard
          icon="bug"
          title={copy.bug.title}
          body={copy.bug.body}
          ariaLabel={copy.bug.title}
          onClick={() => setModal("bug")}
        />
      </FeatureCardRow>

      <Section title={copy.general}>
        <MenuListRow
          icon="at"
          title={copy.tag}
          value={identity?.handle ? fmt(copy.tagValue, { handle: identity.handle }) : copy.noTag}
          control={
            tagChangeable && <PillButton label={copy.changeTag} onClick={() => setModal("name")} />
          }
        />
        <MenuListRow
          icon="eye-off"
          title={copy.hideBalance}
          control={
            <GradientToggle
              isOn={hideBal}
              ariaLabel={copy.hideBalance}
              onChange={(on) => savePrefs(database, { hideBalances: String(on) })}
            />
          }
        />
        <MenuListRow
          icon="database"
          title={usageDataCopy.label}
          control={
            <GradientToggle isOn={consent} ariaLabel={usageDataCopy.label} onChange={setConsent} />
          }
        />
        <MenuListRow
          icon="palette-line"
          title={copy.appearance}
          control={
            <SegmentedControl
              variant="brand"
              ariaLabel={copy.appearance}
              options={THEMES}
              value={theme}
              onChange={(next) => page.theme.set(next)}
            />
          }
        />
      </Section>

      <Section title={copy.security}>
        <MenuListRow
          icon="key"
          title={copy.passkeys}
          subtitle={synced}
          onClick={() => setModal("passkeys")}
          value={
            addBadge ? (
              <StatusBadge label={copy.addBadge[addBadge]} badgeStyle="pending" />
            ) : (
              level &&
              !synced && (
                <ProtectionLevelText level={protection.level}>
                  {fmt(copy.passkeysProtection, { level })}
                </ProtectionLevelText>
              )
            )
          }
        />
        {/* Only adding a backup passkey makes an entry. */}
        {(backupPasskeySettingsEnabled || historyRow !== "none") && (
          <MenuListRow
            icon="history-clock"
            title={historyCopy.title}
            onClick={() => setModal("history")}
            value={
              historyRow === "found" ? (
                <StatusBadge label={historyCopy.row.found} badgeStyle="paid" />
              ) : (
                historyCopy.row[historyRow]
              )
            }
          />
        )}
      </Section>

      <Section title={copy.paymentRequests} badge={copy.newBadge}>
        <MenuListRow
          icon="contacts-line"
          title={copy.nonContact.title}
          subtitle={copy.nonContact.body}
          wrap
          footer={
            nonContact.requests.length > 0 && (
              <PillButton
                label={fmt(copy.nonContact.pending, { count: nonContact.requests.length })}
                trailingIcon="arrow-right-s-line"
                onClick={() => navigate(NON_CONTACT_REQUESTS_PATH)}
              />
            )
          }
          control={
            <GradientToggle
              isOn={nonContact.allowed}
              ariaLabel={copy.nonContact.title}
              onChange={(on) => void nonContact.setAllowed(on)}
            />
          }
        />
      </Section>

      <Section title={copy.others}>
        <MenuListRow
          icon="question-circle"
          title={copy.faqs}
          external
          onClick={openExternal(FAQ_URL)}
        />
        <MenuListRow
          icon="gift"
          title={copy.sponsored}
          value={allowanceRowValue(allowance.snapshot)}
          onClick={() => setModal("allowance")}
        />
        <MenuListRow icon="shield-check" title={copy.limits} onClick={() => setModal("limits")} />
      </Section>

      <Section title={copy.socials}>
        <MenuListRow icon="x-logo" title={copy.followX} external onClick={openExternal(X_URL)} />
      </Section>

      <Section title={copy.advanced}>
        <MenuListRow icon="eth-line" title={copy.network} value={config.network} />
        {identity && (
          <MenuListRow
            icon="wallet-line"
            title={copy.l2Address}
            value={phone ? shortAddr(identity.address) : identity.address}
          />
        )}
        {configEditor && (
          <MenuListRow
            icon="pencil"
            title={copy.configProfile}
            onClick={() => setModal("config")}
          />
        )}
        {configEditor && (
          <MenuListRow
            icon="pencil"
            title={featuresEditorLabel}
            onClick={() => setModal("features")}
          />
        )}
        <MenuListRow
          icon="file-copy"
          title={copy.contracts}
          onClick={() => setModal("contracts")}
        />
        <MenuListRow
          icon="link"
          title={copy.endpoints}
          value={customEndpointsLabel(config.endpoints) ?? copy.defaultEndpoints}
          onClick={() => setModal("endpoints")}
        />
        <MenuListRow
          icon="inbox-unarchive-line"
          title={copy.recover}
          onClick={() => setModal("recover")}
        />
        <MenuListRow
          icon="trash"
          title={copy.clearData}
          onClick={() => void leavePage(RESET_PATH, true)}
        />
      </Section>

      <span className={styles.version}>{fmt(copy.version, { version: appVersion })}</span>

      {modal === "feedback" && (
        <FeedbackModal
          analyticsConsent={consent}
          onAnalyticsConsent={setConsent}
          onClose={() => setModal(undefined)}
        />
      )}
      {modal === "bug" && (
        <BugReportModal
          analyticsConsent={consent}
          onAnalyticsConsent={setConsent}
          onClose={() => setModal(undefined)}
        />
      )}
      {modal === "contracts" && <ContractAddressesModal onClose={() => setModal(undefined)} />}
      {modal === "passkeys" && (
        <PasskeysSheet from="settings_row" onClose={() => setModal(undefined)} />
      )}
      {modal === "history" && <AccountHistorySheet onClose={() => setModal(undefined)} />}
      {modal === "allowance" && (
        <WalletAboutLimitsSheet
          topic="sponsorship"
          capacity={false}
          onClose={() => setModal(undefined)}
        />
      )}
      {modal === "limits" && (
        <WalletAboutLimitsSheet capacity={false} onClose={() => setModal(undefined)} />
      )}
      {modal === "endpoints" && (
        <EndpointsModal config={config} onClose={() => setModal(undefined)} />
      )}
      {configEditor && modal === "config" && (
        <ConfigProfileModal onClose={() => setModal(undefined)} />
      )}
      {configEditor && modal === "features" && (
        <FeaturesModal onClose={() => setModal(undefined)} />
      )}
      {modal === "recover" && <StrandedRecoveryModal onClose={() => setModal(undefined)} />}
      {modal === "name" && identity?.handle && (
        <ChooseNameSheet
          tag={identity.handle}
          claim={claimName}
          onClose={() => setModal(undefined)}
        />
      )}
    </div>
  )
}
