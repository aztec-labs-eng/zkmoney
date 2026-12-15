import { Modal } from "./Modal"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import copy from "./LogoutBlockedModal.copy"

/**
 * Shown to a logout while the tag is still registering. OK keeps the session; the small link
 * under it logs out all the same, for someone who has weighed that.
 */
export function LogoutBlockedModal({
  onClose,
  onConfirm,
}: {
  onClose: () => void
  onConfirm: () => void
}) {
  return (
    <Modal
      variant="bare"
      label={copy.label}
      className="ww-modal--create ww-logout"
      onClose={onClose}
    >
      <div className="ww-modal__close">
        <TopNavIconButton variant="sheet" icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      <div className="ww-logout__icon">
        <Icon name="logout" size={32} color="#fff" />
      </div>
      <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
        {copy.title}
      </GradientText>
      <p className="ww-logout__body">{copy.body}</p>
      <div className="ww-logout__actions">
        <PrimaryGradientButton title={copy.ok} buttonStyle="secondary" onClick={onClose} />
      </div>
      <button type="button" className="zkm-btn-reset ww-logout__anyway" onClick={onConfirm}>
        {copy.logOutAnyway}
      </button>
    </Modal>
  )
}
