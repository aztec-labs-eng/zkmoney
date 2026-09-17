import { assertCanonicalDispatch } from "./canonical-target.mjs"
import { requestId, validateCanonicalRequest } from "./canonical-release.mjs"
const request = JSON.parse(process.env.DESIRED_REQUEST)
validateCanonicalRequest(request)
if (
  request.target !== "canonical-production" ||
  request.revision !== process.env.GITHUB_SHA ||
  requestId(request) !== process.env.DESIRED_REQUEST_ID
)
  throw new Error("Production request identity differs from the approved release")
assertCanonicalDispatch(request, process.env.GITHUB_REF)
