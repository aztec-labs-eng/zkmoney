import { createContext, ReactNode, useContext } from "react"
import { useEmail } from "../hooks/useEmail"
import { assert } from "ts-essentials"

type EmailContextProps = ReturnType<typeof useEmail>

const EmailContext = createContext<EmailContextProps | undefined>(undefined)

export const EmailProvider = ({
  children,
  registryUrl,
  googleClientId,
}: {
  children: ReactNode
  registryUrl: string
  googleClientId: string
}) => {
  const email = useEmail(registryUrl, googleClientId)
  return <EmailContext.Provider value={email}>{children}</EmailContext.Provider>
}

export const useEmailContext = (): EmailContextProps => {
  const context = useContext(EmailContext)
  assert(context, "useEmailContext must be used within an EmailProvider")
  return context
}
