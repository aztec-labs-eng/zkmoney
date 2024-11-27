import { PXE } from "@aztec/circuit-types";
import {
  createContext,
  Dispatch,
  SetStateAction,
  useContext,
  ReactNode,
} from "react";
import { usePXE, useSelectedAction, useSelectedPage } from "src/hooks";

interface ConfigContextProps {
  pxe: PXE | null;
  setPXEURL: Dispatch<SetStateAction<string>>;
  selectedAction: string | undefined;
  updateSelectedAction: (action: string | undefined) => void;
  isAssetAction: (method: string) => boolean;
  selectedPage: string | undefined;
  updateSelectedPage: (page: string | undefined) => void;
}

const ConfigContext = createContext<ConfigContextProps | undefined>(undefined);

export const ConfigProvider = ({ children }: { children: ReactNode }) => {
  const { pxe, setPXEURL } = usePXE();
  const { selectedAction, updateSelectedAction, isAssetAction } =
    useSelectedAction();
  const { selectedPage, updateSelectedPage } = useSelectedPage("");

  return (
    <ConfigContext.Provider
      value={{
        pxe,
        setPXEURL,
        selectedAction,
        updateSelectedAction,
        isAssetAction,
        selectedPage,
        updateSelectedPage,
      }}
    >
      {children}
    </ConfigContext.Provider>
  );
};

export const useConfigContext = () => {
  const context = useContext(ConfigContext);
  if (!context) {
    throw new Error("useConfigontext must be used within a ConfigProvider");
  }
  return context;
};
