import React, { createContext, useCallback, useContext, useMemo, useState } from "react"
import type { ConnectedAccount } from "../domain"

const STORAGE_KEY = "rk.session"

interface Session {
  account: ConnectedAccount | null
  setAccount: (account: ConnectedAccount) => void
  disconnect: () => void
}

const SessionContext = createContext<Session | null>(null)

function loadStored(): ConnectedAccount | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as ConnectedAccount) : null
  } catch {
    return null
  }
}

/** Holds the connected account for the tab's lifetime, so a refresh mid-flow stays connected. */
export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [account, setAccountState] = useState<ConnectedAccount | null>(loadStored)

  const setAccount = useCallback((next: ConnectedAccount) => {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    setAccountState(next)
  }, [])

  const disconnect = useCallback(() => {
    sessionStorage.removeItem(STORAGE_KEY)
    setAccountState(null)
  }, [])

  const value = useMemo(
    () => ({ account, setAccount, disconnect }),
    [account, setAccount, disconnect],
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): Session {
  const session = useContext(SessionContext)
  if (!session) throw new Error("useSession called outside SessionProvider")
  return session
}
