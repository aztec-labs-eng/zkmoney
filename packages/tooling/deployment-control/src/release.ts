import { createHash } from "node:crypto"
import type { ResolvedTarget } from "./target.ts"

export function digest(value: unknown): string {
  return createHash("sha256")
    .update(
      JSON.stringify(value, (_key, item) =>
        item && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(
              Object.keys(item)
                .sort()
                .map((key) => [key, item[key]]),
            )
          : item,
      ),
    )
    .digest("hex")
}

export function composeRelease(
  target: ResolvedTarget,
  profile: any,
  bundle: any,
  backend: Record<string, any>,
) {
  if (
    !target.installation ||
    profile.profileId !== target.expectedProfileId ||
    !profile.versions?.[profile.current]
  ) {
    throw new Error("Release profile does not belong to the selected installation")
  }
  if (
    bundle.registrationMode !== target.registrationMode ||
    bundle.target !== target.target ||
    bundle.generation !== target.generation ||
    bundle.origin !== target.walletOrigin ||
    bundle.rpId !== target.passkeyRpId ||
    bundle.profileId !== profile.profileId
  ) {
    throw new Error("Wallet artifact does not belong to the selected release")
  }
  const version = profile.versions[profile.current]
  if (
    version.gitSha !== bundle.gitSha ||
    !/^[a-f0-9]{40}$/.test(bundle.gitSha ?? "") ||
    !/^[a-f0-9]{64}$/.test(bundle.bundleSha256 ?? "") ||
    !/^[a-f0-9]{64}$/.test(version.artifactManifestSha256 ?? "") ||
    !Object.keys(version.contracts ?? {}).length ||
    version.nodeUrl !== target.nodeUrl ||
    profile.shared.rollupVersion !== target.shared.rollupVersion ||
    version.oxide?.manifestUrl !== target.oxide.manifestUrl ||
    version.oxide?.expectedGitSha !== target.oxide.expectedGitSha ||
    version.oxide?.portal.toLowerCase() !== target.oxide.portal.toLowerCase()
  ) {
    throw new Error("Wallet artifact, profile, and protocol binding disagree")
  }
  const ancestor = profile.shared.previousGenerationProfile
  if (
    target.generation === "v6" &&
    (!ancestor ||
      ancestor.expectedProfileId !== `${target.profilePrefix}-v5` ||
      !/^\d+\.\d+\.\d+$/.test(ancestor.expectedVersion ?? "") ||
      ancestor.profileUrl !==
        `https://cdn.${target.domain}/profiles/v5/${ancestor.expectedVersion}.json`)
  ) {
    throw new Error("A v6 installation requires its immutable v5 migration ancestor")
  }
  if (
    !Object.keys(backend).length ||
    Object.entries(backend).some(
      ([service, value]) =>
        !/^[a-z][a-z0-9-]+$/.test(service) ||
        !/^sha256:[a-f0-9]{64}$/.test(value.digest ?? "") ||
        !value.image?.endsWith(`:${service}-${bundle.gitSha}`),
    )
  ) {
    throw new Error("Backend images do not match the selected release")
  }
  const record = {
    schemaVersion: 1,
    registrationMode: target.registrationMode,
    target: target.target,
    origin: target.walletOrigin,
    rpId: target.passkeyRpId,
    generation: target.generation,
    gitSha: bundle.gitSha,
    bundleSha256: bundle.bundleSha256,
    profileId: profile.profileId,
    profileVersion: profile.current,
    profileSha256: digest(profile),
    artifactManifestSha256: version.artifactManifestSha256,
    oxide: version.oxide,
    protocol: {
      l1ChainId: target.shared.l1ChainId,
      rollupVersion: target.shared.rollupVersion,
      nameRegistry: target.nameRegistry,
    },
    contracts: version.contracts,
    backend,
    previousGenerationProfile: ancestor ?? null,
  }
  return { sha256: digest(record), record }
}
