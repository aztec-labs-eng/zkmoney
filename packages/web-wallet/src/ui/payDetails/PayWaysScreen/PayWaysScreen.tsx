import { GradientText, TopNavIconButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import { useBack } from "../../parts/hooks"
import { PayWaysEditor } from "../PayWaysEditor/PayWaysEditor"

/** The account's other ways to pay, routed at /pay-ways: what Receive's Edit opens. */
export function PayWaysScreen() {
  const back = useBack("/receive")
  return (
    <div className="ww-panel ww-receive">
      <div className="ww-panel__head ww-modal__head">
        <span className="ww-modal__head-slot">
          <TopNavIconButton icon="arrow-left" ariaLabel={copy.back} onClick={back} />
        </span>
        <span className="ww-modal__head-title">
          <GradientText size={24} weight={700}>
            {copy.title}
          </GradientText>
        </span>
        <span className="ww-modal__head-slot" />
      </div>
      <div className="ww-panel__scroll ww-receive__body">
        <PayWaysEditor />
      </div>
    </div>
  )
}
