import { leavePage } from "../../platform/storage/walletStorage"
import { useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import {
  ComingSoonPill,
  GradientInitialAvatar,
  GradientText,
  GradientToggle,
  Icon,
  IconCircle,
  RowChevron,
  SettingsRow,
  StatusBadge,
  type IconName,
} from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { savePrefs, saveSetting } from "../../platform/storage/deviceKeys"
import { backupPasskeySettingsEnabled } from "../../config/features"
import { useSession } from "../../session/session"
import { appVersion } from "../../lib/analytics"
import { BugReportModal, FeedbackModal } from "../parts/FeedbackModals"
import { ContractAddressesModal } from "./ContractAddressesModal"
import { PasskeysSheet } from "../backupPasskey/PasskeysSheet/PasskeysSheet"
import {
  BackupAddBadge,
  BackupNudgeBadge,
  SettingsBackupNudge,
} from "../backupPasskey/BackupNudge/BackupNudge"
import { allowanceRowValue } from "@obsidion/wallet-features/allowance/allowanceView"
import { useSponsoredAllowance } from "@obsidion/wallet-features/flows/allowance/useSponsoredAllowance"
import { WalletAboutLimitsSheet } from "../limits/AboutLimitsSheet"
import { EndpointsModal, customEndpointsLabel } from "../parts/EndpointsModal"
import { StrandedRecoveryModal } from "../deposit/recovery/StrandedRecoveryModal/StrandedRecoveryModal"
import { NON_CONTACT_REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { useNonContactInbox } from "../requests/NonContactRequestsScreen"
import { RESET_PATH } from "../shell/ResetScreen"
import { BUG_REPORTS_PATH } from "./settingsPaths"
import { fmt } from "@obsidion/wallet-features/fmt"
import { fixedBugReports } from "@obsidion/wallet-features/settings/bugReports"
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
import usageDataCopy from "../parts/usageData.copy"
import copy from "@obsidion/wallet-features/settings/SettingsScreen/SettingsScreen.copy"

// ponytail: hoist to config once a FAQ page exists.
/** The chosen-name claim under this build's asks. */
const claimName = claimChosenName(askRules)

const FAQ_URL = "https://docs.zk.money/docs/faq"
const X_URL = "https://x.com/zk_money"

function Trailing({ children, wrap = false }: { children: string; wrap?: boolean }) {
  const className = wrap
    ? "ww-settings__trailing ww-settings__trailing--wrap"
    : "ww-settings__trailing"
  return <span className={className}>{children}</span>
}

function ExternalLink({ icon, label, href }: { icon: IconName; label: string; href: string }) {
  return (
    <SettingsRow
      icon={icon}
      label={label}
      onClick={() => window.open(href, "_blank", "noopener")}
      trailing={<Icon name="share-box" size={16} color="var(--text-primary)" />}
    />
  )
}

function Section({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="ww-contacts__section">
      <span className="ww-contacts__label">{label}</span>
      <div className="ww-contacts__group">{children}</div>
    </div>
  )
}

/** Settings card: identity, feedback banner, general/others/socials groups, version. */
export function SettingsScreen() {
  const navigate = useNavigate()
  const { bugReports, database, device, identity: entered, page } = useSession()
  const { config } = page
  const hideBal = useStore(device, (s) => s.hideBalances)
  const identity = useStore(entered).value
  const consent = useStore(device, (s) => s.analyticsConsent)
  const setConsent = (granted: boolean) => void saveSetting(database, "analyticsConsent", granted)
  const theme = useStore(page.theme.current)
  const sentReports = useStore(bugReports.list, (set) => set.records.length)
  const fixedReports = useStore(bugReports.list, fixedBugReports)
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
    // The Passkeys sheet, opened from the backup card.
    | "backup"
    | "history"
  >()
  const session = useSession()
  const nonContact = useNonContactInbox()
  const tagChangeable = useRegistrationTagChangeable(session)
  const allowance = useSponsoredAllowance(session)
  const historyRow = useStore(session.accountHistory, selectHistoryRow)

  return (
    <div className="ww-panel ww-panel--settings">
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          Settings
        </GradientText>
      </div>
      <div className="ww-panel__scroll">
        <div className="ww-settings__user">
          <GradientInitialAvatar name={identity?.handle ?? "?"} size={80} />
          <GradientText gradient="title" size={24} weight={600}>
            @{identity?.handle ?? "unknown"}
          </GradientText>
          <span className="ww-settings__domain">.zk.money</span>
        </div>

        <SettingsBackupNudge onAdd={() => setModal("backup")} />

        <div className="ww-settings__banners">
          <button
            type="button"
            className="zkm-btn-reset ww-settings__banner"
            onClick={() => setModal("bug")}
          >
            <IconCircle name="bug" glyphSize={24} />
            <span className="ww-settings__banner-text">
              <span>Report a bug</span>
            </span>
            <Icon name="chevron-right" size={16} color="#fff" />
          </button>

          {sentReports > 0 && (
            <button
              type="button"
              className="zkm-btn-reset ww-settings__banner"
              onClick={() => navigate(BUG_REPORTS_PATH)}
            >
              <IconCircle name="history-clock" glyphSize={24} />
              <span className="ww-settings__banner-text">
                <span>{copy.bugReports}</span>
                <span>{fmt(copy.bugReportsSent, { count: sentReports })}</span>
              </span>
              {fixedReports > 0 && (
                <StatusBadge
                  label={fmt(copy.bugReportsFixed, { count: fixedReports })}
                  badgeStyle="paid"
                />
              )}
              <Icon name="chevron-right" size={16} color="#fff" />
            </button>
          )}

          <button
            type="button"
            className="zkm-btn-reset ww-settings__banner"
            onClick={() => setModal("feedback")}
          >
            <IconCircle name="megaphone" glyphSize={24} />
            <span className="ww-settings__banner-text">
              <span>Provide feedback to improve zk.money</span>
            </span>
            <Icon name="chevron-right" size={16} color="#fff" />
          </button>
        </div>

        <Section label="General">
          <SettingsRow
            icon="eye-off"
            label="Hide balance"
            trailing={
              <GradientToggle
                isOn={hideBal}
                onChange={(on) => savePrefs(database, { hideBalances: String(on) })}
              />
            }
          />
          <SettingsRow
            icon="database"
            label={usageDataCopy.label}
            trailing={<GradientToggle isOn={consent} onChange={setConsent} />}
          />
          <SettingsRow
            icon="sun"
            label={copy.lightMode}
            trailing={
              <GradientToggle
                isOn={theme === "light"}
                onChange={(on) => page.theme.set(on ? "light" : "dark")}
              />
            }
          />
          <SettingsRow
            icon="at"
            label="Tag"
            trailing={
              <>
                <Trailing>{identity ? `@${identity.handle}` : "—"}</Trailing>
                {tagChangeable ? (
                  <button
                    type="button"
                    className="zkm-btn-reset ww-deposit__link"
                    onClick={() => setModal("name")}
                  >
                    Change
                  </button>
                ) : (
                  <Icon name="lock" size={16} color="var(--text-secondary)" />
                )}
              </>
            }
          />
          <SettingsRow
            icon="key"
            label="Passkeys"
            onClick={() => setModal("passkeys")}
            trailing={
              <>
                <BackupAddBadge />
                <BackupNudgeBadge />
                <RowChevron />
              </>
            }
          />
          {/* Only adding a backup passkey makes an entry. */}
          {(backupPasskeySettingsEnabled || historyRow !== "none") && (
            <SettingsRow
              icon="history-clock"
              label={historyCopy.title}
              onClick={() => setModal("history")}
              trailing={
                <>
                  {historyRow === "found" ? (
                    <StatusBadge label={historyCopy.row.found} badgeStyle="paid" />
                  ) : (
                    <Trailing>{historyCopy.row[historyRow]}</Trailing>
                  )}
                  <RowChevron />
                </>
              }
            />
          )}
          <SettingsRow
            icon="link"
            label="Network"
            trailing={<Trailing>{config.network}</Trailing>}
          />
          <SettingsRow
            icon="gift"
            label="Sponsored transactions"
            onClick={() => setModal("allowance")}
            trailing={
              <>
                <Trailing>{allowanceRowValue(allowance.snapshot)}</Trailing>
                <RowChevron />
              </>
            }
          />
          <SettingsRow
            icon="shield-check"
            label="Limits"
            onClick={() => setModal("limits")}
            trailing={<RowChevron />}
          />
        </Section>

        <Section
          label={
            <span className="ww-settings__label">
              Payment requests
              <ComingSoonPill label="New" />
            </span>
          }
        >
          <SettingsRow
            icon="contacts-line"
            label="Allow requests from people not in your contacts"
            className="ww-settings__described"
            description={
              <>
                <span>
                  Anyone who knows your tag can ask you for funds. Their requests go to a separate
                  inbox in Contacts, never to Activity or notifications. Turn this off to block
                  them.
                </span>
                {nonContact.requests.length > 0 && (
                  <button
                    type="button"
                    className="zkm-btn-reset zkm-pressable ww-settings__pending"
                    onClick={() => navigate(NON_CONTACT_REQUESTS_PATH)}
                  >
                    {nonContact.requests.length} pending
                    <Icon name="arrow-right-s-line" size={11} />
                  </button>
                )}
              </>
            }
            trailing={
              <GradientToggle
                isOn={nonContact.allowed}
                onChange={(on) => void saveSetting(database, "allowNonContactRequests", on)}
              />
            }
          />
        </Section>

        <Section label="Others">
          <ExternalLink icon="info-circle" label="FAQs" href={FAQ_URL} />
        </Section>

        <Section label="Socials">
          <ExternalLink icon="share" label="Follow us on X" href={X_URL} />
        </Section>

        <Section label="Advanced">
          {import.meta.env.VITE_CONFIG_EDITOR === "true" && (
            <SettingsRow
              icon="pencil"
              label="Config profile"
              onClick={() => setModal("config")}
              trailing={<RowChevron />}
            />
          )}
          {import.meta.env.VITE_CONFIG_EDITOR === "true" && (
            <SettingsRow
              icon="pencil"
              label={featuresEditorLabel}
              onClick={() => setModal("features")}
              trailing={<RowChevron />}
            />
          )}
          <SettingsRow
            icon="file-copy"
            label="Contract addresses"
            onClick={() => setModal("contracts")}
            trailing={<RowChevron />}
          />
          <SettingsRow
            icon="link"
            label="Endpoints"
            onClick={() => setModal("endpoints")}
            trailing={
              <>
                <Trailing wrap>{customEndpointsLabel(config.endpoints) ?? "Default"}</Trailing>
                <RowChevron />
              </>
            }
          />
          <SettingsRow
            icon="tray-withdraw"
            label="Recover a Deposit"
            onClick={() => setModal("recover")}
            trailing={<RowChevron />}
          />
          <SettingsRow
            icon="trash"
            label="Clear local data"
            onClick={() => void leavePage(RESET_PATH, true)}
            trailing={<RowChevron />}
          />
        </Section>

        <span className="ww-settings__version">V {appVersion}</span>
      </div>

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
      {(modal === "passkeys" || modal === "backup") && (
        <PasskeysSheet
          from={modal === "backup" ? "settings_card" : "settings_row"}
          onClose={() => setModal(undefined)}
        />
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
        <EndpointsModal session={session} config={config} onClose={() => setModal(undefined)} />
      )}
      {import.meta.env.VITE_CONFIG_EDITOR === "true" && modal === "config" && (
        <ConfigProfileModal onClose={() => setModal(undefined)} />
      )}
      {import.meta.env.VITE_CONFIG_EDITOR === "true" && modal === "features" && (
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
