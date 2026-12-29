import { SecondaryPage } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import { useBack } from "../../parts/hooks"
import { PayWaysEditor } from "../PayWaysEditor/PayWaysEditor"

/** The account's other ways to pay, routed at /pay-ways: what Receive's Edit opens. */
export function PayWaysScreen() {
  const back = useBack("/receive")
  return (
    <PayWaysEditor
      onBack={back}
      page={(title, onBack, body) => (
        <SecondaryPage
          title={title}
          back={{ label: copy.back, onClick: onBack }}
          width="form"
          className="ww-receive"
        >
          <div className="ww-receive__body">{body}</div>
        </SecondaryPage>
      )}
    />
  )
}
