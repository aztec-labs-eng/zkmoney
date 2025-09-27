import { createContext, useContext, ReactNode } from "react"
import { useObsidionBridge } from "src/hooks"

type ObsidionBridgeContextProps = ReturnType<typeof useObsidionBridge>

const ObsidionBridgeContext = createContext<ObsidionBridgeContextProps | undefined>(undefined)

export const ObsidionBridgeProvider = ({
  children,
  isPopup = false,
}: {
  children: ReactNode
  isPopup?: boolean
}) => {
  const bridge = useObsidionBridge(isPopup)
  return <ObsidionBridgeContext.Provider value={bridge}>{children}</ObsidionBridgeContext.Provider>
}

export const useObsidionBridgeContext = (): ObsidionBridgeContextProps => {
  const context = useContext(ObsidionBridgeContext)
  if (!context) {
    throw new Error("useObsidionBridgeContext must be used within a ObsidionBridgeProvider")
  }
  return context
}
