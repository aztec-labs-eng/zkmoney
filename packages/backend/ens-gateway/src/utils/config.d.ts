/**
 * ENS Gateway Configuration
 *
 * Reads environment variables with sensible defaults for local development.
 * L1 addresses can come from env vars OR from the address registry via ContractService.
 */
export interface GatewayConfig {
    /** Private key for signing CCIP-Read responses */
    signerPrivateKey: `0x${string}`;
    /** L1 RPC URL */
    l1RpcUrl: string;
    /** L1 chain ID */
    l1ChainId: bigint;
    /** Rollup ID */
    rollupId: string;
    /** StealthDepositFactory address */
    factoryAddress: `0x${string}`;
    /** ObsidionTokenPortal address */
    portalAddress: `0x${string}`;
    /** ERC20 token address */
    tokenAddress: `0x${string}`;
    /** Bridge relayer URL for /sweep-stealth */
    relayerUrl: string;
    /** Server port */
    port: number;
    /** Seconds before signed response expires */
    responseTtl: number;
    /** Milliseconds between sweep poll ticks */
    sweepPollInterval: number;
    /**
     * Hard-stale timeout for sweeping records. After this many ms in the
     * sweeping state, the reconcile loop resets the record back to pending
     * regardless of whether the relayer is reachable. Default 10 minutes.
     */
    sweepStaleAfterMs: number;
    /** Milliseconds between reconcile loop ticks. Default 30 seconds. */
    sweepReconcileInterval: number;
    /** On-chain resolver address (used in signature domain) */
    resolverAddress: `0x${string}`;
    /** Whether Apple App Attest verification is enabled */
    APP_ATTEST_ENABLED: boolean;
    /** Whether the server is running in test mode (skips attest checks) */
    IS_TEST_MODE: boolean;
    /** When true, only mount L2 tag routes — skip all L1 stealth/CCIP infrastructure */
    TAG_RESOLVER_ONLY: boolean;
    /** Override the Apple App Attest Root CA PEM (for testing with mock CA) */
    APP_ATTEST_ROOT_CA_PEM?: string;
    /** Override the App ID used for rpIdHash verification (for testing) */
    APP_ATTEST_APP_ID?: string;
}
export declare function loadConfig(): Promise<GatewayConfig>;
//# sourceMappingURL=config.d.ts.map