import type { ConnectedAccount } from "../../../domain"

/** Account derives on every env; funds were only ever held on v5 (both portals) and v6. */
export const ACCOUNT_MATRIX: ConnectedAccount["matrix"] = [
  { envId: "v4", address: "0x1f4a82c63e91b5d7f0a4c86d04f682a3c91e5b70", found: false },
  { envId: "v5-portal1", address: "0x2a5b93d74f0ac68e1b5d97f2a5b93d70f1ac68e4", found: true },
  { envId: "v5-portal2", address: "0x2a5b93d74f0ac68e1b5d97f2a5b93d70f1ac68e4", found: true },
  { envId: "v6", address: "0x3b6c04e85a1bd79f2c6e08a3b6c04e81a2bd79f5", found: true },
]

export function makeAccount(method: ConnectedAccount["method"]): ConnectedAccount {
  return { method, label: "@mike", matrix: ACCOUNT_MATRIX }
}
