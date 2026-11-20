import { WalletError } from "@obsidion/core/errors"
import { balanceScope, type Write } from "@obsidion/front-core"
import type { Session } from "../../session/session"
import { DEMO_COMPLETE_ADDRESS } from "./demoFixtures"

export async function adjustPracticeBalance(
  session: Session,
  token: string,
  delta: bigint,
  at: number,
  w: Write,
) {
  const store = session.balanceStore
  const scope = balanceScope(session.network, DEMO_COMPLETE_ADDRESS)
  const row = await store?.get(scope, token, w)
  if (
    !store ||
    !row ||
    row.atomic + delta < 0n ||
    !(await store.write(scope, token, row.atomic + delta, row.anchor, at, row.symbol, w))
  )
    throw new WalletError("wallet.notReady", "Practice balance unavailable")
}
