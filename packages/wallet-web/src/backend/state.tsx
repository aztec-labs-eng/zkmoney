// WalletServerState.tsx
import React, { useEffect, useState } from "react";
import { AccountStorage } from "./account";
import { WalletServer } from "./server";
import ConnectWallet from "../components/ConnectWallet";
import { pxe } from "../utils";
import { getKernelAccountWalletWithKey } from "../sdk/kernel";
import { WebauthnAuthenticator } from "../sdk/kernel/authenticators/WebAuthnAuthenticator";
import { requestAccounts } from "./rpc/requestAccounts";

interface WalletServerStateProps {
	isDarkTheme: boolean;
}

const accountStorage: AccountStorage = new AccountStorage();

// TODOs:
// 1: request account flow
//  - create acc on wallet and store key data in localstorage
//  - request account
//  - recover account state correctly including enc key which is fairly possible ig.
//  - show which account is selected
//  - show some data sent from app, e.g. app name or url, on popup
// 2: send tx flow
//  - recover account state
//  - estimateGas
//  - confirms
//  - send tx

export function WalletServerState(props: WalletServerStateProps) {
	const [walletServer, setWalletServer] = useState<WalletServer | null>(null);
	const [currentMethod, setCurrentMethod] = useState<string | null>(null);

	const [methodParams, setMethodParams] = useState<unknown[]>([]);
	const [pendingRequest, setPendingRequest] = useState<{
		requestId: string;
		sourceWindow: Window | MessageEventSource | null;
	} | null>(null);

	console.log("walletServer: ", walletServer);
	console.log("currentMethod: ", currentMethod);
	console.log("methodParams: ", methodParams);

	const updateUI = (
		method: string,
		params?: unknown[],
		request?: {
			requestId: string;
			sourceWindow: Window | MessageEventSource | null;
		}
	) => {
		console.log("updateUI...");

		setCurrentMethod(method);
		setMethodParams(params || []);
		setPendingRequest(request || null);
	};

	const handleConfirm = async () => {
		console.log("handleConfirm in wallet server state...");
		console.log("walletServer: ", walletServer);
		console.log("pendingRequest: ", pendingRequest);
		if (!walletServer || !pendingRequest) return;

		console.log("handleConfirm...");
		const address = await requestAccounts();
		console.log("address:", address);

		console.log("sending response...");
		console.log("pendingRequest.requestId: ", pendingRequest.requestId);
		console.log("pendingRequest.sourceWindow: ", pendingRequest.sourceWindow);

		walletServer.sendResponse(
			{
				requestId: pendingRequest.requestId,
				sourceWindow: pendingRequest.sourceWindow,
			},
			[address]
		);

		console.log("response sent");

		setPendingRequest(null);
		setCurrentMethod(null);
	};

	const handleReject = () => {
		console.log("handleReject...");
		if (pendingRequest) {
			setPendingRequest(null);
			setCurrentMethod(null);
		}
	};

	useEffect(() => {
		// Initialize the wallet server with the updateUI callback
		const wallet = new WalletServer(accountStorage, updateUI);
		setWalletServer(wallet);

		// Cleanup on unmount
		return () => {
			wallet.destroy();
			setWalletServer(null);
		};
	}, [accountStorage]);

	return (
		<>
			{currentMethod === "aztec_requestAccounts" && (
				<ConnectWallet
					isDarkTheme={props.isDarkTheme}
					onConfirm={handleConfirm}
					onReject={handleReject}
				/>
			)}

			{currentMethod === "aztec_sendTransaction" && (
				<div>
					<h2>Send Transaction</h2>
					{/* Implement your UI for handling transactions */}
				</div>
			)}

			{/* Add other method handlers as needed */}
		</>
	);
}
