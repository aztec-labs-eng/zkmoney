// WalletConnectWallet.ts
import { pxe } from "../utils";
import { AccountStorage } from "./account";

interface Message {
	requestId: string;
	data: {
		method: string;
		params?: unknown[];
	};
}

interface ResponseMessage {
	requestId: string;
	data: unknown;
	result?: unknown;
	error?: string;
}

type ConfigEvent = "PopupLoaded" | "PopupUnload" | "PopupLoadedRequest";

type WalletEvent = { event: ConfigEvent };

type MessageEventData = Message | WalletEvent;
// Main wallet server class
export class WalletServer {
	private EXPECTED_ORIGIN = "http://localhost:3000"; // Updated DApp origin

	constructor(
		private accountStorage: AccountStorage,
		private updateUI: (
			method: string,
			params?: unknown[],
			request?: {
				requestId: string;
				sourceWindow: Window | MessageEventSource | null;
			}
		) => void
	) {
		console.log("wallet server...");
		console.log("window.location.host: ", window.location.host);
		this.setupEventListeners();
		console.log("event listeners set up");

		// Notify the DApp that the popup has loaded
		// this.postMessage({ event: "PopupLoaded" }, this.EXPECTED_ORIGIN);
	}

	private setupEventListeners() {
		// Listen for messages from the DApp
		window.addEventListener("message", this.onMessage);
		console.log("window.addEventListener message");
		window.addEventListener("beforeunload", this.onBeforeUnload);
		console.log("window.addEventListener onBeforeUnload");
	}

	private onBeforeUnload = () => {
		// Notify the DApp that the popup is unloading
		// this.postMessage({ event: "PopupUnload" }, this.EXPECTED_ORIGIN);
	};

	public async sendResponse(
		request: {
			requestId: string;
			sourceWindow: Window | MessageEventSource | null;
		},
		result: unknown
	) {
		if (
			request.sourceWindow &&
			typeof request.sourceWindow.postMessage === "function"
		) {
			console.log("sendResponse...");
			console.log("request.requestId: ", request.requestId);
			console.log("request.sourceWindow: ", request.sourceWindow);
			console.log("result: ", result);
			// wait for 10 seconds

			this.postMessage(
				{ requestId: request.requestId, data: { result } },
				this.EXPECTED_ORIGIN,
				request.sourceWindow
			);
		}
	}

	private onMessage = async (event: MessageEvent<MessageEventData>) => {
		// Validate the origin
		console.log("event: ", event);
		// Validate the origin
		if (event.origin !== this.EXPECTED_ORIGIN) {
			console.warn("Origin mismatch. Ignorinopenerg message.");
			return;
		}

		// Check if it's a configuration event
		if ("event" in event.data) {
			const configEvent = event.data.event as ConfigEvent;
			if (configEvent === "PopupLoadedRequest") {
				console.log("Received PopupLoadedRequest from DApp");
				// Send PopupLoaded response
				this.postMessage({ event: "PopupLoaded" }, event.origin, event.source);
			}
			return;
		}

		const message = event.data;
		const { requestId, data } = message as Message;
		console.log("requestId: ", requestId);
		console.log("data: ", data);
		console.log("data.method: ", data.method);
		// const wallet = await this.accountStorage.getCurrentWallet();
		// // localstorage
		// // - webauthn data, e.g. key and credentialId
		// // - account address
		// // web3auth session
		// // - secret key

		// if (!wallet) {
		// 	throw new Error(`No wallet found.`);
		// 	// TODO: can return error message on app side?
		// }

		// 1. check wallet exists
		// - 1.1. yes => continue
		// - 1.2. no => return `Account not found` with link
		// 2. check if wallet is connected
		// - 2.1. yes => continue
		// - 2.2. no => show connection page
		// 3. shows requested page

		// pages
		// 1. connect
		// 2. confirmation
		// 3. approve ( auth wit )
		// 4. change network
		// 5. change account

		try {
			// Update the UI based on the requested method
			this.updateUI(data.method, data.params, {
				requestId,
				sourceWindow: event.source,
			});

			// Process the request
			// let result: unknown;

			switch (data.method) {
				case "aztec_accounts":
					console.log("Handling aztec_accounts");
					break;
				case "aztec_requestAccounts":
					console.log("Handling aztec_requestAccounts");
					// Implement your logic here
					// window.postMessage({ method: "aztec_requestAccounts" }, "*");
					// result = "mock return value";
					break;

				case "aztec_sendTransaction":
					console.log("Handling aztec_sendTransaction");
					// Implement your logic here
					break;

				case "aztec_experimental_createSecretHash":
					console.log("Handling aztec_experimental_createSecretHash");
					// Implement your logic here
					break;

				case "aztec_createAuthWitness":
					console.log("Handling aztec_createAuthWitness");
					// Implement your logic here
					break;

				case "aztec_experimental_tokenRedeemShield":
					console.log("Handling aztec_experimental_tokenRedeemShield");
					// Implement your logic here
					break;

				default:
					throw new Error(`Unsupported method: ${data.method}`);
			}

			// Send success response back to the DApp
			// this.postMessage({ requestId, result }, event.origin);
			// this.postMessage({ requestId, result }, event.origin, event.source);
		} catch (error) {
			// // Send error response back to the DApp
			// this.postMessage(
			// 	{
			// 		requestId,
			// 		error: error instanceof Error ? error.message : String(error),
			// 	},
			// 	event.origin
			// );
			// Send error response back to the DApp
			this.postMessage(
				{
					requestId,
					data: "",
					error: error instanceof Error ? error.message : String(error),
				},
				event.origin,
				event.source
			);
		}
	};

	// private postMessage(
	// 	message: ResponseMessage | { event: ConfigEvent },
	// 	targetOrigin: string
	// ) {
	// 	console.log("Sending message to DApp:", message);
	// 	window.opener?.postMessage(message, targetOrigin);
	// }
	private postMessage(
		message: ResponseMessage | { event: ConfigEvent },
		targetOrigin: string,
		targetWindow: Window | MessageEventSource | null
	) {
		console.log("Sending message to DApp:", message);
		if (targetWindow && typeof targetWindow.postMessage === "function") {
			targetWindow.postMessage(message, { targetOrigin });
		} else {
			console.error("Cannot send message, targetWindow is not valid.");
		}
	}

	// // Method to update the wallet UI based on the requested method
	// private updateUI(method: string, params?: unknown[]) {
	// 	// You can use a state management solution or call a callback to update the UI
	// 	// For example, you might set a state variable or navigate to a different page
	// 	console.log(`Updating UI for method: ${method}`);
	// 	// Implement your UI update logic here
	// }

	// Clean up event listeners when the wallet is destroyed
	public destroy() {
		window.removeEventListener("message", this.onMessage);
		window.removeEventListener("beforeunload", this.onBeforeUnload);
	}
}
