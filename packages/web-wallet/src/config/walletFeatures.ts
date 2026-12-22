import {
  FeaturesDocumentError,
  featuresUrlOf,
  fetchFeaturesDocument,
  parseServedFeatures,
  type Features,
  type FeaturesDocumentErrorCode,
  type ProfileNetwork,
  type RejectedFeature,
} from "@obsidion/config-client"
import { diagnosticText } from "@obsidion/core/errors"

export interface WalletFeaturesBoot {
  features: Features
  issue?: { code: FeaturesDocumentErrorCode | "NO_URL"; message: string }
  rejected: RejectedFeature[]
  bootedFromBaked: boolean
}

export interface LoadWalletFeaturesInput {
  profileUrl: string
  expected: { profileId: string; network: ProfileNetwork }
  baked?: unknown
  forceBaked?: boolean
  fetchImpl?: typeof fetch
  now?: () => Date
}

const none = (issue?: WalletFeaturesBoot["issue"]): WalletFeaturesBoot => ({
  features: {},
  rejected: [],
  bootedFromBaked: false,
  ...(issue && { issue }),
})

const issueOf = (e: unknown): NonNullable<WalletFeaturesBoot["issue"]> => {
  if (e instanceof FeaturesDocumentError) return { code: e.code, message: diagnosticText(e) }
  throw e
}

function fromBaked(
  input: LoadWalletFeaturesInput,
  issue?: WalletFeaturesBoot["issue"],
): WalletFeaturesBoot {
  if (input.baked === undefined) return none(issue)
  try {
    const served = parseServedFeatures(input.baked, input)
    return { features: served.features, rejected: served.rejected, bootedFromBaked: true, issue }
  } catch (e) {
    return none(issueOf(e))
  }
}

export async function loadWalletFeatures(
  input: LoadWalletFeaturesInput,
): Promise<WalletFeaturesBoot> {
  if (input.forceBaked) return fromBaked(input)
  const url = featuresUrlOf(input.profileUrl)
  if (!url)
    return none({ code: "NO_URL", message: `no features document beside ${input.profileUrl}` })
  try {
    const served = await fetchFeaturesDocument(url, input)
    return { features: served.features, rejected: served.rejected, bootedFromBaked: false }
  } catch (e) {
    const issue = issueOf(e)
    return issue.code === "UNREACHABLE" ? fromBaked(input, issue) : none(issue)
  }
}
