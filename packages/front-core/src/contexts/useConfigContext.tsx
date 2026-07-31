import { createContext, useContext, ReactNode } from "react"
import { assert } from "ts-essentials"
import type { ConfigService } from "src/core"

const ConfigContext = createContext<ConfigService | undefined>(undefined)

/** Provides the app's one ConfigService; the composition root constructs and init()s it. */
export const ConfigProvider = ({
  children,
  service,
}: {
  children: ReactNode
  service: ConfigService
}) => {
  return <ConfigContext.Provider value={service}>{children}</ConfigContext.Provider>
}

export const useConfigService = (): ConfigService => {
  const context = useContext(ConfigContext)
  assert(context, "useConfigService must be used within a ConfigProvider")
  return context
}
