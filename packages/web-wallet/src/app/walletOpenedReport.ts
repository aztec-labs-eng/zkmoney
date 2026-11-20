/** The all-user daily count: one identifier-free `wallet_opened` per browser per UTC day. */
import { bestEffort } from "@obsidion/core/errors"
import { task, type Database, type Service, type Task } from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import { fireOnboardingEvent } from "../lib/analytics"
import { markWalletOpened } from "../platform/storage/deviceKeys"

/**
 * Runs once per account session, as soon as the account opens: it counts wallets that hold an
 * account, never a link's visitors, and does not wait for the first balance, which a device catching
 * up can take minutes to show. The day is saved before the ping goes, so a day already saved sends
 * nothing and a ping a closing tab loses is not sent again. A day that cannot be read or saved still
 * sends, and the session runs this once, so such a browser counts once per page load.
 */
export function walletOpenedReport({
  account,
  database,
  now,
}: {
  account: Service<ObsidionAccount>
  database: Database
  now: () => number
}): Task {
  return task("walletOpenedReport", {
    needs: { account },
    every: "once",
    run: async () => {
      const day = new Date(now()).toISOString().slice(0, 10)
      if ((await bestEffort("unknown", markWalletOpened(database, day))) === false) return
      fireOnboardingEvent("wallet_opened")
    },
  })
}
