#!/usr/bin/env tsx
/**
 * Bridge Fee Juice Script
 *
 * Bridges fee juice from L1 to a specific L2 address and claims it using the admin account.
 * Uses Aztec's Sponsored FPC to pay for the L2 claim transaction.
 *
 * Usage:
 *   pnpm bridge:fee-juice --recipient 0x15b7... --amount 10000 --network testnet
 *
 * Required:
 *   --recipient <address>          L2 address to receive fee juice
 *   --sponsoredFpcAddress <addr>   Aztec's Sponsored FPC address (for claim tx fee)
 *
 * Optional:
 *   --amount <number>              Amount in whole fee juice units (default: 1000)
 *   --network <network>            sandbox or testnet (default: testnet)
 *   --adminSecretKey <key>         Admin secret key (or ADMIN_SECRET_KEY env)
 *   --l1PrivateKey <key>           L1 private key (or L1_PRIVATE_KEY env)
 *   --l1RpcUrl <url>               L1 RPC URL (default: Sepolia public RPC)
 *   --timeout <seconds>            Bridge timeout (default: 600)
 *
 * Environment Variables:
 *   ADMIN_SECRET_KEY               Admin account secret key
 *   L1_PRIVATE_KEY                 L1 wallet private key for bridging
 *   L1_MNEMONIC                    L1 wallet mnemonic (fallback if no private key)
 */
export {};
//# sourceMappingURL=bridgeFeeJuice.d.ts.map