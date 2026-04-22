/**
 * SenderDiscoveryService — Receiver-side polling for sender discovery.
 *
 * Polls the sender-discovery backend for new transfer announcements,
 * decrypts sender addresses using the recipient's tagging secret key,
 * verifies integrity (hash check), then registers discovered senders
 * with the local PXE so their notes become discoverable.
 *
 * Cross-platform: works on both mobile and web.
 */
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import type { Fr } from "@aztec/foundation/curves/bn254";
/**
 * Minimal PXE interface — only what this service needs.
 * Avoids coupling to the full PXE type or requiring @aztec/pxe as a dependency.
 */
interface PXELike {
    registerSender(sender: AztecAddress): Promise<AztecAddress>;
}
export declare class SenderDiscoveryService {
    private pxe;
    private myAddress;
    private serviceUrl;
    private cursor;
    private pollTimer;
    private taggingSecretKey?;
    /**
     * @param secretKey — The account's master secret key (Fr). Used to derive the tagging
     *   secret key for decrypting sender-discovery payloads. If omitted, decryption is skipped.
     */
    constructor(pxe: PXELike, myAddress: string, serviceUrl: string, secretKey?: Fr);
    /**
     * Poll once for new senders. Decrypts, verifies, and registers each with PXE.
     * Returns the list of newly discovered sender addresses.
     */
    pollOnce(): Promise<string[]>;
    /**
     * Start periodic polling.
     * @param intervalMs — polling interval in milliseconds (default: 30s)
     */
    startPolling(intervalMs?: number): void;
    /**
     * Stop periodic polling.
     */
    stopPolling(): void;
}
export {};
//# sourceMappingURL=SenderDiscoveryService.d.ts.map