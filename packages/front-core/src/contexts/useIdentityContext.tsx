import { createContext, ReactNode, useContext } from "react"
import { useIdentityRegistry } from "../hooks/useIdentityRegistry"
import { assert } from "ts-essentials"

type IdentityContextProps = ReturnType<typeof useIdentityRegistry>

const IdentityContext = createContext<IdentityContextProps | undefined>(undefined)

export const IdentityProvider = ({ children }: { children: ReactNode }) => {
  const identity = useIdentityRegistry()
  return <IdentityContext.Provider value={identity}>{children}</IdentityContext.Provider>
}

export const useIdentityContext = (): IdentityContextProps => {
  const context = useContext(IdentityContext)
  assert(context, "useIdentityContext must be used within an IdentityProvider")
  return context
}
