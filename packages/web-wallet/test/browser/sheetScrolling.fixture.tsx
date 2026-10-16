import { useEffect } from "react"
import { createRoot } from "react-dom/client"
import "../../../design-system/src/styles/styles.css"
import "../../../design-system/src/styles/cards-modals.css"
import "../../src/ui/shell.css"
import "../../src/ui/flow-layout.css"
import { EarningsCalculatorSheet } from "../../src/features/savings/EarningsCalculator"
import { ContractAddressesModal } from "../../src/ui/ContractAddressesModal"
import { ErrorModalHost } from "../../src/errors/ErrorModalHost"
import { showErrorModal } from "../../src/errors/errorModal"
import { ConfigProfileModal } from "../../src/dev/ConfigProfileModal"

function ErrorFixture() {
  useEffect(() => {
    showErrorModal({
      title: "Scroll regression",
      message: "A long diagnostic report",
      detail: Array.from({ length: 100 }, (_, i) => `Frame ${i}: diagnostic detail`).join("\n"),
      showReport: true,
    })
  }, [])
  return <ErrorModalHost />
}

const sheet = new URLSearchParams(location.search).get("sheet")
const close = () => {}
createRoot(document.getElementById("root")!).render(
  <div className="ww-shell">
    {sheet === "calculator" && (
      <EarningsCalculatorSheet apy={0.05} onClose={close} onMove={close} />
    )}
    {sheet === "addresses" && <ContractAddressesModal onClose={close} />}
    {sheet === "error" && <ErrorFixture />}
    {sheet === "json" && <ConfigProfileModal onClose={close} />}
  </div>,
)
