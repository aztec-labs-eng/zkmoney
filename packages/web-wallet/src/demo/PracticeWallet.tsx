import { WalletError } from "@obsidion/core/errors"
import { useState } from "react"
import { queries } from "@obsidion/front-core"
import { BootGate } from "../BootGate"
import { documentVisible, type PageBoot } from "../app/sessionDeps"
import { resolveBootConfig } from "../config/env"
import { demoBootInput } from "./demoProfile"
import { seedPracticeWallet } from "./seedPracticeWallet"
import { pagePace } from "../platform/pagePace"
import { isPracticeWallet } from "../platform/practiceMode"
import "../../../design-system/src/styles/styles.css"
import "../../../design-system/src/styles/cards-modals.css"

export function PracticeWallet() {
  const [boot] = useState(() => {
    const pace = pagePace()
    return queries({ pace, visible: documentVisible, now: Date.now })<[], PageBoot>("practice", {
      load: async () => {
        if (!isPracticeWallet) throw new WalletError("wallet.notReady", "Practice wallet is not enabled")
        const config = await resolveBootConfig({
          ...demoBootInput({ VITE_PROVER_ENABLED: "false" }),
          demoStorage: false,
          runtime: {},
          readEndpointOverrides: () => ({}),
        })
        return { ...config, page: await seedPracticeWallet(config, pace) }
      },
    })()
  })
  return <BootGate boot={boot} />
}
