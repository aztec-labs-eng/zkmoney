/**
 * Deposit Address Endpoint
 *
 * GET /deposit-address/:tag — generates a fresh stealth deposit address for a
 * registered user. Mobile-friendly alternative to the CCIP-Read flow: the
 * mobile client polls this endpoint to get a CREATE2 address it can fund from
 * a linked wallet, without needing to talk to the on-chain ENS resolver.
 *
 * Requires the user to have registered stealth keys (spendingPublicKey +
 * viewingKeyNodeXpriv). Returns 404 if the tag isn't registered or if the
 * user has no stealth keys on file.
 */
import { Router } from "express";
import type { IUserStore } from "../stores/IUserStore.js";
import type { StealthAddressService } from "../services/StealthAddressService.js";
export declare function createDepositAddressRouter(userStore: IUserStore, stealthService: StealthAddressService, rollupId: string): Router;
//# sourceMappingURL=depositAddress.d.ts.map