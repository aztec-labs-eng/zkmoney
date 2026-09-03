// Shared by the Vercel edge middleware and the API, so no Node APIs here.

/**
 * Secret header the edge middleware stamps on requests it forwards to the AWS API. The API origin
 * is a public custom domain, so anything can reach it directly and set its own `x-forwarded-for`;
 * this header is what separates "came through our edge, where the client IP is Vercel-controlled"
 * from "dialled the origin and made the address up".
 */
export const ORIGIN_VERIFY_HEADER = "x-campaign-origin-verify"
