import { createContext, useContext, ReactNode } from "react";
import { useAsset } from "../hooks/useAsset";

type AssetContextProps = ReturnType<typeof useAsset>;

const AssetContext = createContext<AssetContextProps | undefined>(undefined);

export const AssetProvider = ({ children }: { children: ReactNode }) => {
  const asset = useAsset();

  return (
    <AssetContext.Provider value={asset}>{children}</AssetContext.Provider>
  );
};

export const useAssetContext = (): AssetContextProps => {
  const context = useContext(AssetContext);
  if (!context) {
    throw new Error("useAssetContext must be used within an AssetProvider");
  }
  return context;
};
