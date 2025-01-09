// copied and adapted from CoinbaseWalletSdk: https://github.com/coinbase/coinbase-wallet-sdk/blob/bb531e34133fde40f53229966812b77a6e5a2626/packages/wallet-sdk/src/core/communicator/Communicator.ts
/**
 * Communicates with a wallet popup window for to send and receive messages.
 *
 * This class is responsible for opening a popup window, posting messages to it,
 * and listening for responses.
 *
 * It also handles cleanup of event listeners and the popup window itself when necessary.
 */
export class Communicator {
    constructor(params) {
        this.popup = null;
        this.listeners = new Map();
        this.nonPopupMethods = new Set([
            "aztec_accounts",
            "aztec_sendSessionKeyTransaction",
        ]);
        /**
         * Posts a message to the popup window
         */
        this.postMessage = async (message) => {
            console.log("message in postMessage: ", message);
            const popup = await this.waitForPopupLoaded();
            console.log("popup: ", popup);
            console.log("this.url.origin: ", this.url.origin);
            popup.postMessage(message, this.url.origin);
        };
        this.postRequestAndWaitForResponse = async (request) => {
            console.log("postRequestAndWaitForResponse...");
            console.log("request id in postRequestAndWaitForResponse: ", request.requestId);
            let shouldOpenPopup = true;
            // Check if the method should bypass the popup
            if (typeof request?.data === "object" &&
                request?.data !== null &&
                "method" in request.data &&
                this.nonPopupMethods.has(request.data.method) // change1
            ) {
                console.log(`Method ${request.data.method} does not require popup.`);
                shouldOpenPopup = false; // change2
            }
            console.log("shouldOpenPopup: ", shouldOpenPopup); // change3
            const responsePromise = this.onMessage(({ requestId }) => requestId === request.requestId);
            console.log("responsePromise: ", responsePromise);
            if (shouldOpenPopup) {
                await this.postMessage(request);
            }
            else {
                console.log("Skipping popup for this request.", this.url.origin); // change4
                if (window == parent) {
                    throw new Error("Direct Call Not supported");
                }
                parent.postMessage(request, this.url.origin);
            }
            return await responsePromise;
        };
        /**
         * Listens for messages from the popup window that match a given predicate.
         */
        this.onMessage = async (predicate) => {
            console.log("onMessage...");
            return new Promise((resolve, reject) => {
                const listener = (event) => {
                    console.log("event in listener: ", event);
                    if (event.origin !== this.url.origin)
                        return; // origin validation
                    const message = event.data;
                    if (predicate(message)) {
                        resolve(message);
                        window.removeEventListener("message", listener);
                        this.listeners.delete(listener);
                    }
                };
                window.addEventListener("message", listener);
                this.listeners.set(listener, { reject });
            });
        };
        /**
         * Closes the popup, rejects all requests and clears the listeners
         */
        this.disconnect = () => {
            // Note: keys popup handles closing itself. this is a fallback.
            closePopup(this.popup);
            this.popup = null;
            if (this.popupCloseInterval != null) {
                clearInterval(this.popupCloseInterval);
                this.popupCloseInterval = undefined;
            }
            this.listeners.forEach(({ reject }, listener) => {
                reject(new Error("Request rejected"));
                window.removeEventListener("message", listener);
            });
            this.listeners.clear();
        };
        /**
         * Waits for the popup window to fully load and then sends a version message.
         */
        this.waitForPopupLoaded = async () => {
            console.log("waitForPopupLoaded...");
            if (this.popup && !this.popup.closed) {
                // In case the user un-focused the popup between requests, focus it again
                this.popup.focus();
                return this.popup;
            }
            console.log("waitForPopupLoaded: 1");
            this.popup = openPopup(this.url);
            if (!this.popup && this.fallbackOpenPopup) {
                console.log("failed to open, trying fallback");
                this.popup = await this.fallbackOpenPopup(() => openPopup(this.url));
            }
            console.log("waitForPopupLoaded: 2");
            if (!this.popup) {
                throw new Error("Failed to open popup: failed to load");
            }
            console.log("waitForPopupLoaded: 3");
            this.onMessage(({ event }) => event === "PopupUnload")
                .then(this.disconnect)
                .catch(() => { });
            console.log("waitForPopupLoaded: 4");
            if (this.popupCloseInterval == null) {
                this.popupCloseInterval = setInterval(() => {
                    if (!this.popup || this.popup.closed) {
                        this.disconnect();
                    }
                }, 100);
            }
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const pingInterval = setInterval(() => {
                if (!this.popup || this.popup.closed) {
                    clearInterval(pingInterval);
                    return;
                }
                this.popup.postMessage({ event: "PopupLoadedRequest" }, this.url.origin);
            }, 100);
            try {
                console.log("waitForPopupLoaded: 5");
                // eslint-disable-next-line @typescript-eslint/no-unused-vars
                const message = await this.onMessage(({ event }) => {
                    return event === "PopupLoaded";
                });
                console.log("message in waitForPopupLoaded: ", message);
                console.log("waitForPopupLoaded: 6");
            }
            finally {
                clearInterval(pingInterval);
            }
            return this.popup;
        };
        console.log("Communicator constructor...");
        this.url = new URL(params.url);
        console.log("this.url: ", this.url);
        this.fallbackOpenPopup = params.fallbackOpenPopup;
    }
}
const POPUP_WIDTH = 420;
const POPUP_HEIGHT = 540;
// Window Management
export function openPopup(url) {
    console.log("openPopup...");
    const left = (window.innerWidth - POPUP_WIDTH) / 2 + window.screenX;
    const top = (window.innerHeight - POPUP_HEIGHT) / 2 + window.screenY;
    console.log("left: ", left);
    console.log("top: ", top);
    const popup = window.open(url, "Smart Wallet", `width=${POPUP_WIDTH}, height=${POPUP_HEIGHT}, left=${left}, top=${top}`);
    popup?.focus();
    return popup;
}
export function closePopup(popup) {
    if (popup && !popup.closed) {
        popup.close();
    }
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiQ29tbXVuaWNhdG9yLmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsiLi4vc3JjL0NvbW11bmljYXRvci50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQSxxTUFBcU07QUFFck07Ozs7Ozs7R0FPRztBQUNILE1BQU0sT0FBTyxZQUFZO0lBY3ZCLFlBQVksTUFBb0U7UUFaeEUsVUFBSyxHQUFrQixJQUFJLENBQUE7UUFDM0IsY0FBUyxHQUFHLElBQUksR0FBRyxFQUE2RCxDQUFBO1FBTWhGLG9CQUFlLEdBQWdCLElBQUksR0FBRyxDQUFDO1lBQzdDLGdCQUFnQjtZQUNoQixpQ0FBaUM7U0FDbEMsQ0FBQyxDQUFBO1FBU0Y7O1dBRUc7UUFDSCxnQkFBVyxHQUFHLEtBQUssRUFBRSxPQUFnQixFQUFFLEVBQUU7WUFDdkMsT0FBTyxDQUFDLEdBQUcsQ0FBQywwQkFBMEIsRUFBRSxPQUFPLENBQUMsQ0FBQTtZQUNoRCxNQUFNLEtBQUssR0FBRyxNQUFNLElBQUksQ0FBQyxrQkFBa0IsRUFBRSxDQUFBO1lBQzdDLE9BQU8sQ0FBQyxHQUFHLENBQUMsU0FBUyxFQUFFLEtBQUssQ0FBQyxDQUFBO1lBQzdCLE9BQU8sQ0FBQyxHQUFHLENBQUMsbUJBQW1CLEVBQUUsSUFBSSxDQUFDLEdBQUcsQ0FBQyxNQUFNLENBQUMsQ0FBQTtZQUNqRCxLQUFLLENBQUMsV0FBVyxDQUFDLE9BQU8sRUFBRSxJQUFJLENBQUMsR0FBRyxDQUFDLE1BQU0sQ0FBQyxDQUFBO1FBQzdDLENBQUMsQ0FBQTtRQUVELGtDQUE2QixHQUFHLEtBQUssRUFBcUIsT0FBZ0IsRUFBYyxFQUFFO1lBQ3hGLE9BQU8sQ0FBQyxHQUFHLENBQUMsa0NBQWtDLENBQUMsQ0FBQTtZQUMvQyxPQUFPLENBQUMsR0FBRyxDQUFDLCtDQUErQyxFQUFFLE9BQU8sQ0FBQyxTQUFTLENBQUMsQ0FBQTtZQUUvRSxJQUFJLGVBQWUsR0FBRyxJQUFJLENBQUE7WUFFMUIsOENBQThDO1lBQzlDLElBQ0UsT0FBTyxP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