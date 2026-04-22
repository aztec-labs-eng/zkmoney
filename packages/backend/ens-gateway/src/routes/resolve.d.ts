/**
 * CCIP-Read Gateway Endpoint
 *
 * GET /{sender}/{data} — handles EIP-3668 off-chain lookups from ENS clients.
 *
 * Flow:
 * 1. Decode ABI-encoded callData from URL (contains DNS-encoded name + inner call)
 * 2. Parse username from DNS name
 * 3. Look up user's stealth spending public key + L2 address on the configured rollup
 * 4. Generate fresh stealth deposit address
 * 5. Sign response
 * 6. Return ABI-encoded (address, uint64 expires, bytes sig)
 */
import { Router } from "express";
import type { IUserStore } from "../stores/IUserStore.js";
import type { StealthAddressService } from "../services/StealthAddressService.js";
import type { SigningService } from "../services/SigningService.js";
import type { GatewayConfig } from "../utils/config.js";
export declare function createResolveRouter(stealthService: StealthAddressService, signingService: SigningService, config: GatewayConfig, userStore: IUserStore): Router;
//# sourceMappingURL=resolve.d.ts.map