import type { Manifest } from "../../../domain"

/**
 * Four environment tuples exercising all lifecycle badges, including the v5 portal split: two
 * portals on the same rollup version, each 1:1 with the BOLD it issued.
 */
export const MANIFEST: Manifest = {
  version: "2026-07-30.1",
  pinnedHashes: {
    "manifest": "0x91c4a70b33f2e8d15c6a09e4b7d2f8a1e5c3b6d90f27e41a8b5c9d3e6f102a47",
    "verifier.v5": "0x3e8f1a5c9b2d6e04a7c1f5b8d3e6a90c2f4b7d1e8a5c3f609b2d4e7a1c5f8b30",
    "verifier.v6": "0x7a2d5f8b1e4c90a3d6f2b5e8c1a4d7f0b3e6c9a2d5f8b1e4c70a3d6f9b2e5c81",
  },
  history: [
    {
      id: "v4",
      chainId: 1,
      rollupVersion: "v4",
      portalName: "OxidePortalV0_BOLD",
      portalAddress: "0x4a7f21c93b5e8d16f0a4c7291e5b8d3f6a0c4e72",
      l2Token: { symbol: "BOLD", address: "0x04b7e2a91c5f8d36b0e4a7c1295f8b3d6e0a4c71" },
      endpoints: {
        l1Rpc: "https://rpc.zk.money/l1",
        snapshot: "https://snapshots.zk.money/v4",
      },
      lifecycle: "archived",
      frozenAt: "2024-11-02",
      checkpoint: "0x8f3c61a9d2b5e70c4f1a8d3b6e92c5f0a7d4b1e83c6f92a5d0b7e4c1f83a6d95",
      health: { l1Rpc: "ok", snapshot: "down", tee: "down" },
    },
    {
      id: "v5-portal1",
      chainId: 1,
      rollupVersion: "v5",
      portalName: "OxidePortalV1_BOLD",
      portalAddress: "0x5b82d4f16a9c3e70b5d8f2a61c4e97b0d3f6a825",
      portalLabel: "before 12 Jan 2026",
      l2Token: { symbol: "BOLD", address: "0x05c8f3b62d1a9e47c0b5d8f3162a9e40c7b5d8f2" },
      endpoints: {
        l1Rpc: "https://rpc.zk.money/l1",
        snapshot: "https://snapshots.zk.money/v5-portal1",
        tee: "https://tee.zk.money/v5",
      },
      lifecycle: "frozen",
      frozenAt: "2026-03-03",
      checkpoint: "0x2d95b7e40c1f8a63d2b9e5c70f4a1d83b6e92c5f0a8d4b7e1c63f95a2d0b7e48",
      health: { l1Rpc: "ok", snapshot: "degraded", tee: "ok" },
    },
    {
      id: "v5-portal2",
      chainId: 1,
      rollupVersion: "v5",
      portalName: "OxidePortalV2_BOLD",
      portalAddress: "0x5c93e5a27b0d4f81c6e9a3b72d5f08c1e4a7b936",
      portalLabel: "after 12 Jan 2026",
      l2Token: { symbol: "BOLD", address: "0x05d9a4c73e2b0f58d1c6a9e4273b0f51d8c6a9e3" },
      endpoints: {
        l1Rpc: "https://rpc.zk.money/l1",
        node: "https://node.zk.money/v5",
        snapshot: "https://snapshots.zk.money/v5-portal2",
        tee: "https://tee.zk.money/v5",
        fpc: "https://fpc.zk.money/v5",
      },
      lifecycle: "older",
      health: { l1Rpc: "ok", snapshot: "ok", tee: "ok" },
    },
    {
      id: "v6",
      chainId: 1,
      rollupVersion: "v6",
      portalName: "OxidePortalV1_GILD",
      portalAddress: "0x6d04f682a3c91e5b7d0f4a82c63e91b5d7f0a4c8",
      l2Token: { symbol: "GILD", address: "0x06e1b5d94f3a8c27e0b6d1f5943a8c20e7b6d1f4" },
      endpoints: {
        l1Rpc: "https://rpc.zk.money/l1",
        node: "https://node.zk.money/v6",
        snapshot: "https://snapshots.zk.money/v6",
        tee: "https://tee.zk.money/v6",
        fpc: "https://fpc.zk.money/v6",
      },
      lifecycle: "current",
      health: { l1Rpc: "ok", snapshot: "ok", tee: "ok" },
    },
  ],
}
