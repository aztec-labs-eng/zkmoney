import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"

export function LogoutModal({
  onClose,
  onConfirm,
}: {
  onClose: () => void
  onConfirm: () => void
}) {
  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div className="ww-modal ww-modal--create ww-logout" onClick={(e) => e.stopPropagation()}>
        <div className="ww-modal__close">
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>
        <div className="ww-logout__icon">
          <Icon name="logout" size={32} color="#fff" />
        </div>
        <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
          Logout from zk.money?
        </GradientText>
        <div className="ww-logout__actions">
          <PrimaryGradientButton title="Cancel" buttonStyle="dark" onClick={onClose} />
          <PrimaryGradientButton title="Logout" buttonStyle="dark" onClick={onConfirm} />
        </div>
      </div>
    </div>
  )
}
