// Re-export front-core's ZkJwtService so existing imports from @/backend
// continue to work. The real implementation lives in @obsidion/front-core.
export {
  ZkJwtService,
  type ZkJwtProgress,
  type ZkJwtCallbacks,
  type ZkJwtServiceDeps,
  type CachedZkProof,
} from "@obsidion/front-core"
