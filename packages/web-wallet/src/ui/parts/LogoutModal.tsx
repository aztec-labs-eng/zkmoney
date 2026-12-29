import { Modal } from "./Modal"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import {
  useLeavingLosesTransaction,
  type OpenSession,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import copy from "./LogoutModal.copy"

export function LogoutModal({
  session,
  onClose,
  onConfirm,
}: {
  session: OpenSession
  onClose: () => void
  onConfirm: () => void
}) {
  // Read live: the warning clears by itself if the transaction settles while the sheet is open.
  const losesTransaction = useLeavingLosesTransaction(session)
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
        {losesTransaction ? copy.losesTransaction.title : copy.title}
      </GradientText>
      {losesTransaction && <p className="ww-logout__body">{copy.losesTransaction.body}</p>}
      <div className="ww-logout__actions">
        <PrimaryGradientButton
          title={losesTransaction ? copy.losesTransaction.wait : copy.cancel}
          buttonStyle="secondary"
          onClick={onClose}
        />
        <PrimaryGradientButton
          title={losesTransaction ? copy.losesTransaction.logOutAnyway : copy.logOut}
          buttonStyle="secondary"
          onClick={onConfirm}
        />
      </div>
    </Modal>
  )
}
