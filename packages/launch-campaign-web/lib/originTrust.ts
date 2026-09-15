// Shared by the Vercel edge middleware and the API, so no Node APIs here.

/**
 * Secret header the edge middleware stamps on requests it forwards to the AWS API. The API origin
 * is a public custom domain, so anything can reach it directly and set its own `x-forwarded-for`;
 * this header is what separates "came through our edge, where the client IP is Vercel-controlled"
 * from "dialled the origin and made the address up".
 */
export const ORIGIN_VERIFY_HEADER = "x-campaign-origin-verify"

/**
 * Viewer address written by the CloudFront viewer-request function (iac/launch-campaign/frontend.tf).
 * CloudFront removes a viewer's `x-real-ip` and only appends to `x-forwarded-for`, so the address
 * the edge saw travels in a header only that function writes. Read only behind
 * ORIGIN_VERIFY_HEADER.
 */
export const EDGE_VIEWER_IP_HEADER = "x-campaign-viewer-ip"
