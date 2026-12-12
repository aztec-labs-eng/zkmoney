/**
 * Where `Vault.json` comes from. The file is the compiled card Vault of the settlement approach,
 * copied as is from the zkmoney-card repository. Nothing here compiles Noir: replace the file and
 * these fields together when the Vault changes.
 */
export const VAULT_SOURCE = {
  repository: "https://github.com/aztec-labs-eng/zkmoney-card",
  path: "contracts/vault",
  /** The commit that last changed `contracts/vault`; the artifact is the compile of that tree. */
  commit: "482f1b87f6948815488b44f348f420276bf632a5",
  /** `git rev-parse <commit>:contracts/vault`, to check the tree. */
  treeHash: "640b8265d603e70f1c348ae28067ad9e83b9d6c2",
  aztecVersion: "6.0.0",
  /** sha256 of `Vault.json`. */
  sha256: "797b9250c964f50356e59db8e1b41f61c3fdb1d359eccc2d9ea818b22b8910a6",
} as const
