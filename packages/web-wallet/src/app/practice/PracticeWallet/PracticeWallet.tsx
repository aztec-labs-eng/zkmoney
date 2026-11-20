import { WalletError } from "@obsidion/core/errors"
import type { Root } from "react-dom/client"
import { BootGateView } from "../../../BootGate"
import { resolveBootConfig } from "../../../config/env"
import { demoBootInput } from "../demoProfile"
import { seedPracticeWallet } from "../seedPracticeWallet"
import { pagePace } from "../../../platform/pagePace"
import { isPracticeWallet } from "../../../platform/practiceMode"
import { retryPracticeStartup } from "../practiceNavigation"
import "../../../../../design-system/src/styles/styles.css"
import "../../../../../design-system/src/styles/cards-modals.css"

export async function mountPracticeWallet(root: Root) {
  root.render(<BootGateView state={{ status: "pending" }} retry={retryPracticeStartup} />)
  try {
    if (!isPracticeWallet)
      throw new WalletError("wallet.notReady", "Practice wallet is not enabled")
    const config = await resolveBootConfig({
      ...demoBootInput({ VITE_PROVER_ENABLED: "false" }),
      demoStorage: false,
      runtime: {},
      readEndpointOverrides: () => ({}),
    })
    const page = await seedPracticeWallet(config, pagePace())
    root.render(
      <BootGateView
        state={{ status: "ready", value: { ...config, page } }}
        retry={retryPracticeStartup}
      />,
    )
  } catch (error) {
    root.render(<BootGateView state={{ status: "failed", error }} retry={retryPracticeStartup} />)
  }
}
