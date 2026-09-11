/**
 * Registers a tenant's request key with a running scanner.
 *
 *   pnpm credential:register <tenant> <publicKey>
 *
 * The key is the base64url Ed25519 public key the mail extension's popup shows. Reads
 * INVOICE_SCANNER_ADMIN_TOKEN from the environment (.env.local, then .env); INVOICE_SCANNER_URL
 * names the scanner, default http://localhost:$PORT.
 */

import dotenv from "dotenv"

dotenv.config({ path: [".env.local", ".env"] })

async function main(): Promise<void> {
  const [tenant, publicKey] = process.argv.slice(2)
  if (!tenant || !publicKey) throw new Error("usage: registerCredential.ts <tenant> <publicKey>")

  const token = process.env.INVOICE_SCANNER_ADMIN_TOKEN?.trim()
  if (!token) throw new Error("INVOICE_SCANNER_ADMIN_TOKEN is not set")
  const base = (
    process.env.INVOICE_SCANNER_URL?.trim() ||
    `http://localhost:${process.env.PORT?.trim() || 8065}`
  ).replace(/\/$/, "")

  const res = await fetch(`${base}/tenants/${encodeURIComponent(tenant)}/credential`, {
    method: "PUT",
    headers: { "content-type": "application/json", "authorization": `Bearer ${token}` },
    body: JSON.stringify({ publicKey }),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${res.status} from ${base}: ${text}`)
  console.log(text)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
