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
			// TODO: https://chatgpt.com/share/671ebf29-4a20-8013-85f7-8b5190ad5e43
		}

		const message = event.data;
		const { requestId, data } = message as Message;
		console.log("requestId: ", requestId);
		console.log("data: ", data);
		console.log("data.method: ", data.method);

		this.updateUI(data.method, data.params, {
			requestId,
			sourceWindow: event.source,
		});
	};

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
		let sd: WindowPostMessageOptions;
	}

	// Clean up event listeners when the wallet is destroyed
	public destroy() {
		window.removeEventListener("message", this.onMessage);
		window.removeEventListener("beforeunload", this.onBeforeUnload);
	}
}
