import { createContext, useContext, ReactNode } from "react"
import { useAsset } from "../hooks/useAsset"
import { assert } from "ts-essentials"
// import { UseCommunicator } from "src/hooks"

type AssetContextProps = ReturnType<typeof useAsset>

const AssetContext = createContext<AssetContextProps | undefined>(undefined)

export const AssetProvider = ({
  children,
}: // useCommunicator,
{
  children: ReactNode
  // useCommunicator: UseCommunicator
}) => {
  // const asset = useAsset(useCommunicator)
  const asset = useAsset()

  return <AssetContext.Provider value={asset}>{children}</AssetContext.Provider>
}

export const useAssetContext = (): AssetContextProps => {
  const context = useContext(AssetContext)
  assert(context, "useAssetContext must be used within an AssetProvider")
  return context
}
