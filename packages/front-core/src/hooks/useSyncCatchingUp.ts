import { useEffect, useState } from "react"
import { globalEventEmitter } from "../core/services/GlobalEventEmitter"

/** True while the transfer scanner runs its first pass on a device with no cursor (fresh login). */
export function useSyncCatchingUp(): boolean {
  const [catchingUp, setCatchingUp] = useState(() => globalEventEmitter.isSyncCatchingUp())
  useEffect(() => {
    setCatchingUp(globalEventEmitter.isSyncCatchingUp())
    globalEventEmitter.onSyncCatchUpChanged(setCatchingUp)
    return () => globalEventEmitter.offSyncCatchUpChanged(setCatchingUp)
  }, [])
  return catchingUp
}
