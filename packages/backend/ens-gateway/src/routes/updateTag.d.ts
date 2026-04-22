/**
 * Tag Update Endpoint
 *
 * PUT /update-tag — renames a tag. The old tag is retired with a successor pointer.
 * Auth: Schnorr signature over (oldTag, newTag, l2Address) using the owner's tagging key.
 */
import { Router } from "express";
import type { IUserStore } from "../stores/IUserStore.js";
import type { PgAppAttestStore } from "../stores/PgAppAttestStore.js";
import type { AppAttestVerifier } from "../services/AppAttestVerifier.js";
import type { GatewayConfig } from "../utils/config.js";
export declare function createUpdateTagRouter(userStore: IUserStore, appAttestVerifier: AppAttestVerifier, appAttestStore: PgAppAttestStore, config: GatewayConfig): Router;
//# sourceMappingURL=updateTag.d.ts.map