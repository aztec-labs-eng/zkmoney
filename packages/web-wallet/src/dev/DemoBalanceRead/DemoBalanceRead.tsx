import { useEffect } from "react"
import { balanceScope, BalanceStorage } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { session } from "../../platform/session"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { DEMO_COMPLETE_ADDRESS, DEMO_L2_TOKEN } from "../demoFixtures"

/** The fixture has no sync: rewriting the seeded balance stands in for this session's read. */
export default function DemoBalanceRead() {
  useEffect(() => {
    // Starts the session's balances first, so the write lands after the session began.
    void session().balances
    const storage = BalanceStorage.get(webStorage)
    const scope = balanceScope(getConfig().network, DEMO_COMPLETE_ADDRESS)
    void storage.getBalance(scope, DEMO_L2_TOKEN).then((seeded) => {
      if (seeded !== undefined) void storage.updateBalance(scope, DEMO_L2_TOKEN, seeded)
    })
  }, [])
  return null
}
