const targets = {
  "canonical-staging": {
    tier: "staging",
    accountId: "482881544723",
    network: "testnet",
    chainId: "11155111",
    frontendUrl: "https://wallet.staging.zk.money/",
    profileId: "staging-v5",
    profileUrl: "https://cdn.staging.zk.money/profiles/staging-v5.json",
    accountUrl: "https://account.staging.zk.money",
    passkeyEnvironment: "staging",
    passkeyRpId: "staging.zk.money",
  },
  "canonical-production": {
    tier: "prod",
    accountId: "478111025638",
    network: "mainnet",
    chainId: "1",
    frontendUrl: "https://wallet.zk.money/",
    profileId: "prod-v5",
    profileUrl: "https://cdn.zk.money/profiles/prod-v5.json",
    accountUrl: "https://account.zk.money",
    passkeyEnvironment: "production",
    passkeyRpId: "auth.zk.money",
  },
}

export function canonicalTarget(target) {
  if (!Object.hasOwn(targets, target)) throw new Error("Unknown canonical target")
  return Object.freeze({ ...targets[target] })
}

export function assertCanonicalDispatch(request, ref) {
  canonicalTarget(request.target)
  if (
    request.target === "canonical-production" &&
    !/^refs\/tags\/v[0-9]+\.[0-9]+\.[0-9]+-desired$/.test(ref)
  )
    throw new Error("Production requires an approved immutable vX.Y.Z-desired tag")
}
