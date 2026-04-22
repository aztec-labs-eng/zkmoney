/**
 * App Attest key attestation
 *
 * POST / — body: { keyId, attestation, l2Address, taggingPublicKey }
 *
 * Registers an Apple App Attest device key, anchored on the taggingPublicKey
 * (immutable identity). No user record is required — attestation can happen
 * before tag registration.
 *
 * The clientDataHash binds (l2Address, taggingPublicKey) together so the
 * Apple attestation itself proves the identity binding — no separate
 * signature is needed.
 */
import { Router } from "express";
import type { AppAttestVerifier } from "../services/AppAttestVerifier.js";
import type { PgAppAttestStore } from "../stores/PgAppAttestStore.js";
import type { GatewayConfig } from "../utils/config.js";
export declare function createAttestKeyRouter(appAttestVerifier: AppAttestVerifier, appAttestStore: PgAppAttestStore, config: GatewayConfig): Router;
//# sourceMappingURL=attestKey.d.ts.map