import { showErrorModal } from "../../errors/errorModal"
import { isPracticeWallet } from "../../platform/practiceMode"

export function blockPracticeAction(): boolean {
  if (!isPracticeWallet) return false
  showErrorModal({
    title: "Demo wallet",
    message: "This action is unavailable in the demo. Nothing was changed or shared.",
  })
  return true
}
