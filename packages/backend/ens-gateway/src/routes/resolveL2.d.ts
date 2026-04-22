/**
 * L2 Address Resolution Endpoint
 *
 * GET /resolve-l2/:tag?rollup=<id> — resolves a tag to its L2 address on a specific rollup.
 * Returns 404 for unknown tags or if the user has no address on the requested rollup.
 * Returns 410 for retired tags.
 */
import { Router } from "express";
import type { IUserStore } from "../stores/IUserStore.js";
export declare function createResolveL2Router(userStore: IUserStore): Router;
//# sourceMappingURL=resolveL2.d.ts.map