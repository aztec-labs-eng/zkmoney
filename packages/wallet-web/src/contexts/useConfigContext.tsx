import { PXE } from "@aztec/circuit-types"
import { createContext, Dispatch, SetStateAction, useContext, ReactNode } from "react"
import { usePXE, useSelectedAction, useSelectedPage } from "src/hooks"

export type Action = "send" | "shield" | "unshield" | "receive"

interface ConfigContextProps {
  pxe: PXE | null
  pxeURL: string
  changePXEURL: (url: string) => void
  selectedAction: Action | undefined
  updateSelectedAction: (action: Action | undefined) => void
  isAssetAction: (method: string) => boolean
  selectedPage: string | undefined
  updateSelectedPage: (page: string | undefined) => void
}

const ConfigContext = createContext<ConfigContextProps | undefined>(undefined)

export const ConfigProvider = ({ children }: { children: ReactNode }) => {
  const { pxe, pxeURL, changePXEURL } = usePXE()
  const { selectedAction, updateSelectedAction, isAssetAction } = useSelectedAction()
  const { selectedPage, updateSelectedPage } = useSelectedPage("")

  return (
    <ConfigContext.Provider
      value={{
        pxe,
        pxeURL,
        changePXEURL,
        selectedAction,
        updateSelectedAction,
        isAssetAction,
        selectedPage,
        updateSelectedPage,
      }}
    >
      {children}
    </ConfigContext.Provider>
  )
}

export const useConfigContext = () => {
  const context = useContext(ConfigContext)
  if (!context) {
    throw new Error("useConfigontext must be used within a ConfigProvider")
  }
  return context
}
