/**
 * Tag Lookup Endpoint
 *
 * GET /lookup/:tag — checks if a tag exists and returns its status.
 * Used by the mobile client to check tag availability and detect retired tags.
 *
 * The tag param is normalized (lowercased, @ prefix and .zk.money suffix stripped)
 * and validated via Zod middleware before reaching the handler.
 *
 * TODO: Tag-based lookups are fragile because tags are mutable. See
 * docs/improvements.md for the planned userId-based lookup approach.
 */
import { Router } from "express";
import type { IUserStore } from "../stores/IUserStore.js";
export declare function createLookupTagRouter(userStore: IUserStore): Router;
//# sourceMappingURL=lookupTag.d.ts.map