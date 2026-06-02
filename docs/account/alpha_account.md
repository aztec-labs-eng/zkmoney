# ObsidionAccountAlpha (deprecated — see README)

> **This document is deprecated.** It has been unified into and superseded by
> [`README.md`](./README.md), the current authoritative reference for the Obsidion account model.

Please read [`README.md`](./README.md) instead. It covers the account as both a contract and a
wallet: the secret-key (MSK) model, the passkey signing key, key/address derivation, the
private-contract deployment model, entrypoints, the batched-authwit model, recovery, cancel, the
security model, the "alpha" rationale, and future directions.

Several claims in the previous version of this file had drifted from the source and are
**corrected** in the README:

- **Recovery signature** — `recover_account` no longer takes `npk_m`/`ivpk_m`/`partial_address` as
  arguments; those are fetched from the PXE oracle, and the signature takes `fee_method` +
  `fee_call`. See [README → Recovery](./README.md#recovery).
- **MSK storage** — the MSK is **not** synced to iCloud Keychain today; it is device-local and
  biometric-gated. See [README → The secret key (MSK)](./README.md#the-secret-key-msk).
- **PRF** — WebAuthn PRF is no longer a *rejected* recovery alternative; it is a forward direction
  for cross-device secret-key sync. See [README → Future directions](./README.md#future-directions).
