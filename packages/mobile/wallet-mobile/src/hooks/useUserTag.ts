import { useEffect, useState } from "react"

import { ENS_GATEWAY_URL } from "../config"

interface AccountLike {
  getAddress: () => unknown
}

/**
 * Resolves the current user's Aztec tag from the ENS gateway by L2 address.
 *
 * Returns "" until the gateway responds; never throws. Mirrors the previous
 * inline fetch at app/(tabs)/index.tsx so multiple tabs can share one source
 * of truth (home, payments, activity).
 */
export function useUserTag(obsidionAccount: AccountLike | null | undefined): string {
  const [userTag, setUserTag] = useState("")

  useEffect(() => {
    if (!obsidionAccount) return
    const l2Address = obsidionAccount.getAddress()?.toString()
    if (!l2Address) return
    fetch(`${ENS_GATEWAY_URL}/resolve-owner/${encodeURIComponent(l2Address)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.tag) setUserTag(data.tag)
      })
      .catch(() => {})
  }, [obsidionAccount])

  return userTag
}
