import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { GradientText, Icon } from "@obsidion/web-ds"
import { PaylinkInfoModal, isPaylinkInfoHidden, shownVariant } from "../paylink/PaylinkInfoModal"
import { voucherAvailable } from "../paylink/sponsoredPaylink"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import { PanelScrollArea } from "../../ui/PanelScrollArea"
import { PaymentRequestsSummary } from "../requests/PaymentRequestsSummary"
import { StableCopy } from "../../ui/StableCopy"

const SEND_LINE = [
  "Pay anyone via paylink. They'll need a zk.money account to claim.",
  "Pay anyone, no account needed. They claim to zk.money or any ETH address.",
]

export function PaymentsScreen() {
  const navigate = useNavigate()
  const [info, setInfo] = useState(false)
  const newLink = () => navigate("/links/new")
  const viewContacts = () => navigate("/contacts")
  const infoHidden = isPaylinkInfoHidden()
  const deps = usePaylinkDeps()
  // Undefined while the allowance read is in flight.
  const [voucher, setVoucher] = useState<boolean>()
  useEffect(() => {
    setVoucher(undefined)
    if (!deps) return
    let stale = false
    void voucherAvailable(deps).then((ok) => !stale && setVoucher(ok))
    return () => {
      stale = true
    }
  }, [deps])

  return (
    <div className="ww-panel ww-panel--entry">
      <div className="ww-panel__head">
        <GradientText className="zkm-type-page-title">Payments</GradientText>
      </div>
      <PanelScrollArea>
        <div className="ww-send-paylink">
          <PaymentRequestsSummary />
          <button
            type="button"
            className="zkm-btn-reset ww-send-option ww-entry-option"
            onClick={() => (infoHidden ? newLink() : setInfo(true))}
          >
            <span className="ww-send-option__body">
              <span className="ww-send-option__icon">
                <Icon name="link" size={24} color="#fff" />
              </span>
              <span className="ww-send-option__text">
                <span className="zkm-type-card-title">Send via Paylink</span>
                <span className="zkm-type-caption">
                  <StableCopy variants={SEND_LINE} shown={shownVariant(voucher)} />
                </span>
              </span>
            </span>
            <Icon
              className="ww-entry-option__chevron"
              name="chevron-right"
              size={16}
              color="var(--text-secondary)"
            />
          </button>
          <button
            type="button"
            className="zkm-btn-reset ww-send-option ww-entry-option"
            onClick={() => navigate("/requests/new")}
          >
            <span className="ww-send-option__body">
              <span className="ww-send-option__icon">
                <Icon name="qr-code" size={24} color="#fff" />
              </span>
              <span className="ww-send-option__text">
                <span className="zkm-type-card-title">Request via link/code</span>
                <span className="zkm-type-caption">
                  Anyone can pay you at this link from zk.money or a standard Ethereum wallet.
                </span>
              </span>
            </span>
            <Icon
              className="ww-entry-option__chevron"
              name="chevron-right"
              size={16}
              color="var(--text-secondary)"
            />
          </button>
          <button
            type="button"
            className="zkm-btn-reset ww-send-option ww-entry-option"
            onClick={viewContacts}
          >
            <span className="ww-send-option__body">
              <span className="ww-send-option__icon">
                <Icon name="contacts-line" size={24} color="#fff" />
              </span>
              <span className="ww-send-option__text">
                <span className="zkm-type-card-title">Pay/Request directly</span>
                <span className="zkm-type-caption">
                  Send or request funds from your zk.money contacts.
                </span>
              </span>
            </span>
            <Icon
              className="ww-entry-option__chevron"
              name="chevron-right"
              size={16}
              color="var(--text-secondary)"
            />
          </button>
        </div>
      </PanelScrollArea>
      {info && (
        <PaylinkInfoModal
          offerHide
          voucher={voucher}
          onClose={() => setInfo(false)}
          onGotIt={() => {
            setInfo(false)
            newLink()
          }}
        />
      )}
    </div>
  )
}
