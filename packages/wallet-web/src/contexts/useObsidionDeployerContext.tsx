import { createContext, useContext, ReactNode } from "react"
import { assert } from "ts-essentials"
import { useObsidionDeployer } from "src/hooks/useObsidionDeployer"

type ObsidionDeployerContextProps = ReturnType<typeof useObsidionDeployer>

const ObsidionDeployerContext = createContext<ObsidionDeployerContextProps | undefined>(undefined)
ObsidionDeployerContext.displayName = "ObsidionDeployerContext"

export const ObsidionDeployerProvider = ({ children }: { children: ReactNode }) => {
  const obsidionDeployer = useObsidionDeployer()

  return (
    <ObsidionDeployerContext.Provider value={obsidionDeployer}>
      {children}
    </ObsidionDeployerContext.Provider>
  )
}

export const useObsidionDeployerContext = (): ObsidionDeployerContextProps => {
  const context = useContext(ObsidionDeployerContext)
  assert(context, "useObsidionDeployerContext must be used within an ObsidionDeployerProvider")
  return context
}
