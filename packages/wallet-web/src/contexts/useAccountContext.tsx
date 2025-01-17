import { createContext, ReactNode, useContext } from "react";
import { useAccount } from "../hooks/useAccount";
import { KernelAccountWalletWithKey } from "src/backend";

type AccountContextProps = {
  kernelAccount: KernelAccountWalletWithKey | undefined;

} & Omit<ReturnType<typeof useAccount>, 'kernelAccount'>;

const AccountContext = createContext<AccountContextProps | undefined>(
  undefined
);

export const AccountProvider = ({ children }: { children: ReactNode }) => {
  const account = useAccount();
  return (
    <AccountContext.Provider value={account}>
      {children}
    </AccountContext.Provider>
  );
};

export const useAccountContext = (): AccountContextProps => {
  const context = useContext(AccountContext);
  if (!context) {
    throw new Error("useAccountContext must be used within an AccountProvider");
  }
  return context;
};
