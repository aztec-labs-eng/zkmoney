import { createContext, ReactNode, useContext } from "react"
import { useEmail } from "../hooks/useEmail"
import { assert } from "ts-essentials"

type EmailContextProps = ReturnType<typeof useEmail> & { paylinkStorageUrl?: string }

const EmailContext = createContext<EmailContextProps | undefined>(undefined)

export const EmailProvider = ({
  children,
  registryUrl,
  googleClientId,
  paylinkStorageUrl,
}: {
  children: ReactNode
  registryUrl: string
  googleClientId: string
  paylinkStorageUrl?: string
}) => {
  const email = useEmail(registryUrl, googleClientId)
  const value = { ...email, paylinkStorageUrl }
  return <EmailContext.Provider value={value}>{children}</EmailContext.Provider>
}

export const useEmailContext = (): EmailContextProps => {
  const context = useContext(EmailContext)
  assert(context, "useEmailContext must be used within an EmailProvider")
  return context
}
