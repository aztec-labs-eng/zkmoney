import { createContext, ReactNode, useContext } from "react";
import { useAccount } from "../hooks/useAccount";

type AccountContextProps = ReturnType<typeof useAccount>;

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
