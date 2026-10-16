import { createRoot } from "react-dom/client"
import "../../../design-system/src/styles/styles.css"
import "../../src/ui/shell.css"
import "../../src/ui/flow-layout.css"
import { VerifyPastUserModal } from "../../src/features/onboarding/VerifyPastUserModal"
import { useVerifyOpen } from "../../src/features/onboarding/usePastUserCheck"

function Fixture() {
  const open = useVerifyOpen()
  return open ? <VerifyPastUserModal onChoose={() => {}} onKeepRandom={() => {}} onPickInstead={() => {}} /> : null
}

createRoot(document.getElementById("root")!).render(<Fixture />)
