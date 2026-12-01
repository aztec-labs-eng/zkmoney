import type { FaucetRequest, FaucetResponse } from "../_lib/http.js"
// Explicit .js extensions: the deployed function runs as native Node ESM.
import { SESSION_COOKIE } from "../_lib/auth.js"
import { expireCookie } from "../_lib/cookies.js"

export default async function handler(req: FaucetRequest, res: FaucetResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" })
  }
  res.setHeader("Set-Cookie", expireCookie(SESSION_COOKIE))
  return res.status(200).json({ ok: true })
}
