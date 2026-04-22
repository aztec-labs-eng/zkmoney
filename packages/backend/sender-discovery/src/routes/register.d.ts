/**
 * POST /register — Device registration via App Attest
 *
 * Enrolls an Ed25519 public key bound to a sender hash (domain-separated SHA256).
 * Server never sees the raw sender address.
 */
import { Router } from "express";
import type { AppAttestVerifier } from "../services/AppAttestVerifier.js";
import type { DeviceKeyStore } from "../stores/DeviceKeyStore.js";
export interface RegisterRouterOptions {
    rateLimit?: boolean;
}
export declare function createRegisterRouter(appAttestVerifier: AppAttestVerifier, deviceKeyStore: DeviceKeyStore, options?: RegisterRouterOptions): Router;
//# sourceMappingURL=register.d.ts.map