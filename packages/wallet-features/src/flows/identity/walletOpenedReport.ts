import { bestEffort } from "@obsidion/core/errors"
import {
  task,
  type Database,
  type PlatformTelemetry,
  type Service,
  type Task,
} from "@obsidion/front-core/headless"
import type { ObsidionAccount } from "@obsidion/sdk"

export function walletOpenedReport({
  account,
  database,
  now,
  telemetry,
  markWalletOpened,
}: {
  account: Service<ObsidionAccount>
  database: Database
  now: () => number
  telemetry: Pick<PlatformTelemetry, "onboardingEvent">
  markWalletOpened: (database: Database, day: string) => Promise<boolean>
}): Task {
  return task("walletOpenedReport", {
    needs: { account },
    every: "once",
    run: async () => {
      const day = new Date(now()).toISOString().slice(0, 10)
      if ((await bestEffort("unknown", markWalletOpened(database, day))) === false) return
      telemetry.onboardingEvent("wallet_opened")
    },
  })
}
