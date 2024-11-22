import React, { createContext, ReactNode, useContext } from "react";
import { useAccount } from "../hooks/useAccount";
import {
	AccountStorage,
	KernelAccountWalletWithKey,
	TransactionService,
} from "src/backend";

interface AccountContextProps {
	accountExists: boolean;
	kernelAccount?: KernelAccountWalletWithKey;
	accountStorage: AccountStorage;
	transactionService: TransactionService | null;
	createAccount: (name: string, manualSecretKey?: string) => Promise<void>;
	removeAccount: () => Promise<void>;
	switchAccount: (
		index: number
	) => Promise<KernelAccountWalletWithKey | undefined>;
	recoverSecretKey: () => Promise<void>;
}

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
