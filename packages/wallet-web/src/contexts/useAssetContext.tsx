import { createContext, useContext, ReactNode } from "react";
import { useAsset } from "../hooks/useAsset";
import { AccountTokenService, TokenService } from "src/backend";
import { Asset } from "src/utils/types";
import { AccountWallet, TxReceipt } from "@aztec/aztec.js";
import { FieldsOf } from "@aztec/aztec.js";

interface AssetContextProps {
	tokenService: TokenService | null;
	accountTokenService: AccountTokenService | null;
	assets: Asset[] | null;
	selectedAsset: Asset | undefined;
	setSelectedAsset: (asset: Asset | undefined) => void;
	loadAssets: (skipLocal?: boolean) => Promise<void>;
	assetsLoading: boolean;
	sendTxHash: string | undefined;
	isLoading: boolean;
	error: string | undefined;
	setError: (error: string | undefined) => void;
	sendToken: (
		token: string,
		to: string,
		amount: number,
		pub: boolean
	) => Promise<FieldsOf<TxReceipt> | undefined>;
	shieldToken: (
		token: string,
		amount: number,
		sender?: AccountWallet
	) => Promise<FieldsOf<TxReceipt> | undefined>;
	unshieldToken: (
		token: string,
		to: string,
		amount: number,
		sender?: AccountWallet
	) => Promise<FieldsOf<TxReceipt> | undefined>;
}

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
