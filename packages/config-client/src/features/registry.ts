import { acrossFeature } from "./definitions/across.js"
import { v5SnapshotFeature } from "./definitions/v5Snapshot.js"
import type { FeatureRegistry, FeaturesOf, ResolvedFeaturesOf } from "./define.js"

export const FEATURES = [acrossFeature, v5SnapshotFeature] as const satisfies FeatureRegistry

export type Features = FeaturesOf<typeof FEATURES>
export type ResolvedFeatures = ResolvedFeaturesOf<typeof FEATURES>
