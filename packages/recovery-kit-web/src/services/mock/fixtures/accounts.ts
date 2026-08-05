import type { L2Account } from "../../../domain"

/**
 * Addresses match the connect-time ACCOUNT_MATRIX where they overlap. v5 carries two accounts
 * (the AlphaV1 account predating the contract upgrade, plus the AlphaV2 one), and AlphaV2 has
 * distinct class IDs on v5 and v6: same source, different bytecode per rollup.
 */
export const L2_ACCOUNTS: L2Account[] = [
  {
    id: "acct-v4-alpha1",
    rollupVersion: "v4",
    contractVersion: "ObsidionAccountAlphaV1",
    classId: "0x0f2b81c4a7d3e695b0c2f8a41d6e93b5c7f0a2d81e4b6c93f5a0d7b2e81c4f63",
    address: "0x1f4a82c63e91b5d7f0a4c86d04f682a3c91e5b70",
    status: "empty",
  },
  {
    id: "acct-v5-alpha1",
    rollupVersion: "v5",
    contractVersion: "ObsidionAccountAlphaV1",
    classId: "0x1a6d92e5b8c30f74a1d6b92e58c3f07a4d1b6e92c58f30a7d4b1e69c25f83a07",
    address: "0x7c31d95e2a8bf46c0d73a1e95c28bf40d7c31a9e",
    status: "active",
  },
  {
    id: "acct-v5-alpha2",
    rollupVersion: "v5",
    contractVersion: "ObsidionAccountAlphaV2",
    classId: "0x2b7e03f6c9d41a85b2e7c03f69d4a18b5e2c70f3a6d91b4e87c20f53a6d9b1e4",
    address: "0x2a5b93d74f0ac68e1b5d97f2a5b93d70f1ac68e4",
    status: "active",
  },
  {
    id: "acct-v6-alpha2",
    rollupVersion: "v6",
    contractVersion: "ObsidionAccountAlphaV2",
    classId: "0x3c8f14a7d0e52b96c3f8d14a70e5b29c6f38d1a407e5c2b96d38f14a70e5b2c9",
    address: "0x3b6c04e85a1bd79f2c6e08a3b6c04e81a2bd79f5",
    status: "active",
  },
]
