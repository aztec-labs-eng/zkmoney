import { createHash } from "node:crypto"

const { REF, SOURCE_REVISION, DESIRED_REVISION, DESIRED_REQUEST_ID, BUILD_ONLY, SERVICES } =
  process.env
if (DESIRED_REVISION) {
  const id = createHash("sha256")
    .update(
      JSON.stringify({ revision: DESIRED_REVISION, service: "account-service", target: "staging" }),
    )
    .digest("hex")
  if (
    !/^[0-9a-f]{40}$/.test(DESIRED_REVISION) ||
    SOURCE_REVISION !== DESIRED_REVISION ||
    DESIRED_REQUEST_ID !== id ||
    BUILD_ONLY !== "true" ||
    SERVICES !== "account-service"
  )
    throw new Error(
      "A desired backend build requires the pinned revision, request identity and account-service build-only mode",
    )
} else if (REF !== "refs/heads/next" || DESIRED_REQUEST_ID) {
  throw new Error(
    "Backend deployment requires next; other refs only support a checked desired image build",
  )
}
