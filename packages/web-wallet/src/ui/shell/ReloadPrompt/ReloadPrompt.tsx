import { GradientText, PrimaryGradientButton } from "@zkmoney/design-system"
import type { WebAlphaAuthService } from "../../../platform/auth/WebAlphaAuthService"
import { reloadPage } from "../../../platform/storage/pageExit"
import { walletStoreIsPersistent } from "../../../platform/storage/walletStorage"
import { useSession } from "../../../session/session"
import { Modal } from "../../parts/Modal"
import styles from "./ReloadPrompt.module.css"
import copy from "./ReloadPrompt.copy"

/** The new version signs this session in from its cached key, which only a persistent store keeps. */
const reloadKeepsSession = (auth: WebAlphaAuthService) =>
  walletStoreIsPersistent() && auth.keyCached()

/** Asks to reload onto the new version; Later and closing call `onLater`. */
export function ReloadPrompt({ onLater }: { onLater(): void }) {
  const { auth } = useSession()
  return (
    <Modal
      variant="bare"
      label={copy.label}
      className="ww-modal--create ww-logout"
      onClose={onLater}
    >
      <div data-testid="migration-repoint-modal" className={styles.prompt}>
        <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
          {copy.title}
        </GradientText>
        <p className="ww-logout__body">
          {reloadKeepsSession(auth) ? copy.reload : copy.reloadSignIn}
        </p>
        <div className="ww-logout__actions">
          <PrimaryGradientButton title={copy.later} buttonStyle="secondary" onClick={onLater} />
          <PrimaryGradientButton title={copy.action} onClick={() => void reloadPage()} />
        </div>
      </div>
    </Modal>
  )
}
