import { createHash, randomUUID } from "node:crypto"

export const sharedStack = () => Boolean(process.env.E2E_COORDINATOR_URL)

export function suiteHandle(caseId: string): string {
  const scope = process.env.E2E_RUN_KEY
    ? `${process.env.E2E_RUN_KEY}:${process.env.E2E_SUITE_ID}:${caseId}`
    : randomUUID()
  return `${caseId.slice(0, 3)}${createHash("sha256").update(scope).digest("hex").slice(0, 12)}`
}
