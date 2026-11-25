import { NO_SERVICE, serviceStatus, type Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useMemo } from "react"

/** The page's check as the signed-in account sees it. */
export function usePastUserCheck({
  pastUser,
  identity,
  account,
}: Pick<Session, "pastUser" | "identity" | "account">) {
  const unlocked = useStore(account ?? NO_SERVICE, serviceStatus) === "ready"
  const address = useStore(identity, (i) => i.value?.address)
  const owner = unlocked ? address : undefined
  const recalled = useMemo(() => pastUser.recall(owner), [pastUser, owner])
  const state = useStore(pastUser.state, () => pastUser.current(owner, recalled))
  return { state, owner }
}
