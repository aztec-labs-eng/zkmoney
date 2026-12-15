import { leavePage } from "../../platform/storage/pageExit"
import { useState, type ReactNode } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import {
  ComingSoonPill,
  DestructiveActionButton,
  FeatureCard,
  FeatureCardRow,
  GradientToggle,
  MenuList,
  MenuListRow,
  PageHeader,
  PillButton,
  ProfileHeader,
  Section as PageSection,
  SectionHeader,
  SegmentedControl,
  StatusBadge,
} from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { savePrefs, saveSetting } from "../../platform/storage/deviceKeys"
import type { Theme } from "../../platform/storage/theme"
import { useSession } from "../../session/session"
import { appVersion } from "../../lib/analytics"
import { fmt } from "../../lib/fmt"
import { BugReportModal, FeedbackModal } from "../parts/FeedbackModals"
import { ContractAddressesModal } from "./ContractAddressesModal"
import { PasskeysSheet } from "../backupPasskey/PasskeysSheet/PasskeysSheet"
import { PasskeysRow } from "../backupPasskey/PasskeysRow/PasskeysRow"
import { allowanceRowValue } from "@obsidion/wallet-features/allowance/allowanceView"
import { useSponsoredAllowance } from "@obsidion/wallet-features/flows/allowance/useSponsoredAllowance"
import { WalletAboutLimitsSheet } from "../limits/AboutLimitsSheet"
import { EndpointsModal, customEndpointsLabel } from "../parts/EndpointsModal"
import { StrandedRecoveryModal } from "../deposit/recovery/StrandedRecoveryModal/StrandedRecoveryModal"
import { NON_CONTACT_REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { useNonContactInbox } from "../requests/NonContactRequestsScreen"
import { RESET_PATH } from "../shell/ResetScreen"
import { BUG_REPORTS_PATH } from "./settingsPaths"
import {
  bugReportsListed,
  fixedBugReportCount,
} from "@obsidion/wallet-features/settings/bugReports"
import {
  ConfigProfileModal,
  FeaturesModal,
  featuresEditorLabel,
} from "../../dev/ConfigProfileModal"
import { useRegistrationTagChangeable } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { ChooseNameSheet } from "../deposit/ChooseNameSheet/ChooseNameSheet"
import { claimChosenName } from "@obsidion/wallet-features/flows/onboarding/oxideOnboarding"
import { askRules } from "../../app/askRules"
import { selectHistoryRow } from "@obsidion/wallet-features/flows/backupPasskey/accountHistory"
import { AccountHistorySheet } from "../backupPasskey/AccountHistorySheet/AccountHistorySheet"
import historyCopy from "@obsidion/wallet-features/backupPasskey/AccountHistorySheet/AccountHistorySheet.copy"
import { shortAddr } from "../parts/format"
import { useLinkSharing } from "../parts/hooks"
import { useShellActions } from "../shell/AppShell/AppShell"
import { payPageUrl } from "@obsidion/wallet-features/flows/requests/requestLinkCreation"
import { usePhoneLayout } from "../parts/usePhoneLayout"
import usageDataCopy from "../parts/usageData.copy"
import copy from "@obsidion/wallet-features/settings/SettingsScreen/SettingsScreen.copy"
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

/**
 * Settings: on a phone no title, and the account and its Your code and Share link first; the feedback cards; General,
 * Security, Payment requests, Others, Socials and Advanced; then Log out.
 */
export function SettingsScreen() {
  const navigate = useNavigate()
  const phone = usePhoneLayout()
  const { bugReports, database, device, identity: entered, page } = useSession()
  const { config } = page
  const hideBal = useStore(device, (s) => s.hideBalances)
  const identity = useStore(entered).value
  const consent = useStore(device, (s) => s.analyticsConsent)
  const setConsent = (granted: boolean) => void saveSetting(database, "analyticsConsent", granted)
  const theme = useStore(page.theme.current)
  const reportsListed = useStore(bugReports.list, bugReportsListed)
  const sentReports = useStore(bugReports.list, (set) => set.records.length)
  const fixedReports = useStore(bugReports.list, fixedBugReportCount)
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
  const session = useSession()
  const nonContact = useNonContactInbox()
  // The bell's move entry opens Account history through the router; closing it consumes the link.
  const routed = !!(useLocation().state as { openAccountHistory?: true } | null)?.openAccountHistory
  const closeHistory = () => {
    setModal(undefined)
    if (routed) navigate(".", { replace: true, state: null })
  }
  const tagChangeable = useRegistrationTagChangeable(session)
  const allowance = useSponsoredAllowance(session)
  const historyRow = useStore(session.accountHistory, selectHistoryRow)
  const configEditor = import.meta.env.VITE_CONFIG_EDITOR === "true"
  const { openReceive, logOut } = useShellActions()
  const handle = identity?.handle
  const payPage = handle
    ? payPageUrl(session.page.platform.links.requestOrigin(session.network), handle)
    : undefined
  const sharing = useLinkSharing(
    session.page,
    payPage,
    handle ? fmt(copy.tagValue, { handle }) : undefined,
  )

  return (
    <div className={styles.page} data-testid="settings">
      {!phone && <PageHeader title={copy.title} />}
      {phone && identity && (
        <ProfileHeader
          name={handle ?? shortAddr(identity.address)}
          domain={handle && copy.profile.domain}
          subtitle={copy.profile.subtitle}
          actions={[
            { label: copy.profile.yourCode, icon: "qr-code", onClick: () => openReceive() },
            ...(payPage
              ? [
                  {
                    label: sharing.copied ? copy.profile.copied : copy.profile.shareLink,
                    icon: "share",
                    onClick: () => void sharing.share(),
                  },
                ]
              : []),
          ]}
        />
      )}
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
        <PasskeysRow onClick={() => setModal("passkeys")} />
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
                trailingIcon="chevron-right"
                onClick={() => navigate(NON_CONTACT_REQUESTS_PATH)}
              />
            )
          }
          control={
            <GradientToggle
              isOn={nonContact.allowed}
              ariaLabel={copy.nonContact.title}
              onChange={(on) => void saveSetting(database, "allowNonContactRequests", on)}
            />
          }
        />
      </Section>

      <Section title={copy.others}>
        {reportsListed && (
          <MenuListRow
            icon="history-clock"
            title={copy.bugReports}
            subtitle={
              sentReports > 0 ? fmt(copy.bugReportsSent, { count: sentReports }) : undefined
            }
            value={
              fixedReports > 0 && (
                <StatusBadge
                  label={fmt(copy.bugReportsFixed, { count: fixedReports })}
                  badgeStyle="paid"
                />
              )
            }
            onClick={() => navigate(BUG_REPORTS_PATH)}
          />
        )}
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
            icon="wallet"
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
        <MenuListRow icon="copy" title={copy.contracts} onClick={() => setModal("contracts")} />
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

      <DestructiveActionButton
        title={copy.logOut}
        icon="logout"
        iconPosition="leading"
        onClick={logOut}
      />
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
          onSent={bugReports.sent}
          network={config.network}
          onClose={() => setModal(undefined)}
        />
      )}
      {modal === "contracts" && <ContractAddressesModal onClose={() => setModal(undefined)} />}
      {modal === "passkeys" && (
        <PasskeysSheet from="settings_row" onClose={() => setModal(undefined)} />
      )}
      {(modal === "history" || routed) && <AccountHistorySheet onClose={closeHistory} />}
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
        <EndpointsModal session={session} config={config} onClose={() => setModal(undefined)} />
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
