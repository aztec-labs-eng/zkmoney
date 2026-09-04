import {
  DestructiveActionButton,
  GradientText,
  Icon,
  PrimaryGradientButton,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { forgetThisBrowser } from "../features/identity/forgetThisBrowser"

/** Confirm before the browser forgets every account on it. */
export function ForgetBrowserModal({ onClose }: { onClose: () => void }) {
  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div
        className="ww-modal ww-modal--create ww-logout"
        onClick={(e) => e.stopPropagation()}
        data-testid="forget-browser-modal"
      >
        <div className="ww-modal__close">
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>
        <div className="ww-logout__icon">
          <Icon name="logout" size={32} color="#fff" />
        </div>
        <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
          Forget this browser?
        </GradientText>
        <p className="ww-paylink-summary__caption" style={{ textAlign: "center" }}>
          Every account on this browser is signed out and loses its saved key. Local activity,
          contacts, and preferences here are erased. Your passkeys and your accounts stay; the next
          visit asks for your phone, and this browser's note database remains until you clear site
          data, so balances resync.
        </p>
        <div className="ww-logout__actions">
          <PrimaryGradientButton title="Cancel" buttonStyle="dark" onClick={onClose} />
          <span data-testid="forget-browser-confirm">
            <DestructiveActionButton
              title="Forget this browser"
              icon="logout"
              onClick={() => void forgetThisBrowser()}
            />
          </span>
        </div>
      </div>
    </div>
  )
}
