/**
 * Tag Registration Endpoint
 *
 * POST /register-tag — registers a tag (username) mapped to a user identity.
 *
 * Auth: Schnorr signature over (tag, l2Address, taggingPublicKey).
 * Optional: App Attest assertion when enabled and not in test mode.
 */
import { Router } from "express";
import type { IUserStore } from "../stores/IUserStore.js";
import type { PgAppAttestStore } from "../stores/PgAppAttestStore.js";
import type { AppAttestVerifier } from "../services/AppAttestVerifier.js";
import type { GatewayConfig } from "../utils/config.js";
export declare function createRegisterTagRouter(userStore: IUserStore, appAttestVerifier: AppAttestVerifier, appAttestStore: PgAppAttestStore, config: GatewayConfig): Router;
//# sourceMappingURL=registerTag.d.ts.map