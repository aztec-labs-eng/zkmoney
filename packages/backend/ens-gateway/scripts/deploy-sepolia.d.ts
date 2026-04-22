#!/usr/bin/env tsx
/**
 * Sepolia Deployment Script for ENS Resolver
 *
 * Deploys ObsidionStealthResolver to Sepolia (or reuses existing),
 * registers a .eth name via commit-reveal, creates a subdomain,
 * and sets the resolver on it.
 *
 * Prerequisites:
 *   1. Build contracts: cd packages/l1-bridge && forge build
 *   2. Deploy L1 bridge: cd packages/l1-bridge && pnpm deploy:sepolia
 *   3. Create .env with required variables (see .env.example)
 *   4. Fund the deployer with Sepolia ETH
 *
 * Usage: pnpm deploy:sepolia
 */
import "dotenv/config";
//# sourceMappingURL=deploy-sepolia.d.ts.map