// Re-export front-core's ZkJwtStorage so existing imports from @/backend/zkJwt
// continue to work. The real implementation lives in @obsidion/front-core.
export {
  ZkJwtStorage,
  type ZkJwtState,
  type ZkJwtCacheMetadata,
  type ProofBundle,
} from "@obsidion/front-core"
