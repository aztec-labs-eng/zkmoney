import { useState } from "react"
import { NumberedStepRow } from "@zkmoney/design-system"
import { Modal } from "../parts/Modal"
import { savePrefs } from "../../platform/storage/deviceKeys"
import { useSession } from "../../session/session"
import envelope from "../../assets/paylink/paylink-envelope.webp"
import { StableCopy } from "../parts/StableCopy"
import copy from "@zkmoney/wallet-features/paylink/PaylinkInfoModal/PaylinkInfoModal.copy"

/** Which variant to show: none while the sponsorship read is in flight. */
export function shownVariant(voucher: boolean | undefined): number | undefined {
  return voucher === undefined ? undefined : Number(voucher)
}

const steps = (voucher: boolean | undefined) =>
  [
    [copy.shareTitle, copy.shareBody],
    [copy.chooseTitle, <StableCopy variants={copy.receive} shown={shownVariant(voucher)} />],
    [copy.reclaimTitle, copy.reclaimBody],
  ] as const

/**
 * Explains paylinks. `offerHide` adds "Don't show this again", saved on "Got it!" only. Without
 * `voucher` (a sponsored cash-out to Ethereum), the claimer needs a zk.money account. Lines that depend on
 * `voucher` keep the height of their tallest wording and stay blank until it is known.
 */
export function PaylinkInfoModal({
  offerHide,
  voucher,
  onClose,
  onGotIt,
}: {
  offerHide: boolean
  voucher: boolean | undefined
  onClose: () => void
  onGotIt: () => void
}) {
  const [dontShowAgain, setDontShowAgain] = useState(true)
  const { database } = useSession()

  return (
    <Modal variant="create" className="ww-paylink-info" label={copy.title} onClose={onClose}>
      <div className="ww-create-modal__body">
        <div className="ww-paylink-info__intro">
          <div className="ww-invite-modal-head">
            <img src={envelope} alt="" width={120} height={102} />
            <h2 className="ww-invite-modal-title ww-invite-modal-title--lg">{copy.title}</h2>
            <p className="ww-paylink-info__lead">
              <StableCopy variants={copy.lead} shown={shownVariant(voucher)} />
            </p>
          </div>
          {steps(voucher).map(([title, body], i) => (
            <NumberedStepRow key={title} index={i + 1}>
              <b>{title}</b>
              {body}
            </NumberedStepRow>
          ))}
        </div>
        {offerHide && (
          <label className="ww-deposit-warning__again">
            <input
              type="checkbox"
              checked={dontShowAgain}
              onChange={(e) => setDontShowAgain(e.target.checked)}
            />
            {copy.dontShowAgain}
          </label>
        )}
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-deposit__btn"
          onClick={() => {
            if (offerHide && dontShowAgain) savePrefs(database, { hidePaylinkInfo: "true" })
            onGotIt()
          }}
        >
          {copy.gotIt}
        </button>
      </div>
    </Modal>
  )
}
