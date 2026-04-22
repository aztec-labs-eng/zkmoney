/**
 * Owner Resolution Endpoint
 *
 * GET /resolve-owner/:address — given an L2 address, returns the active tag
 * for the user owning that address (or `tag: null` if no record exists).
 *
 * Used by the mobile app to display a friendly tag in transaction history /
 * profile views when only the L2 address is known.
 */
import { Router } from "express";
import type { IUserStore } from "../stores/IUserStore.js";
export declare function createResolveOwnerRouter(userStore: IUserStore): Router;
//# sourceMappingURL=resolveOwner.d.ts.map