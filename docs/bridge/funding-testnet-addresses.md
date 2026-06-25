---
title: Testnet asserted-token funding
---
# Testnet asserted-token funding

`packages/backend/scripts/fundTestnetAddress.ts` funds an arbitrary Aztec testnet address with private asserted-token USDC by driving the production L1 stealth-deposit path: derive the one-off stealth sweep fields, ask the live `StealthDepositFactory.computeAddress(...)` for the deployable CREATE2 address, mint oxide L1 USDC to that address with a dedicated minter EOA, then ask a bridge-relayer to sweep and TEE-claim on L2. The deployed factory response is the operational source of truth; local bytecode prediction is only a parity/dev diagnostic.

The script is intentionally L1 + HTTP only. It does not start PXE, create an Aztec wallet, prove, or claim directly; the loopback bridge-relayer owns the TEE signer, PasswordFPC, PXE, proving, and the L2 claim.

## Inputs

```sh
cd packages/backend
FUNDER_MINTER_PRIVATE_KEY=0x... \
L1_RPC_URL_TESTNET=https://... \
pnpm fund:testnet 0x1111111111111111111111111111111111111111111111111111111111111111 100 \
  --relayerUrl http://127.0.0.1:3458
```

The recipient is the current Aztec SDK address form: `0x` plus 32 bytes. Use the account address returned by `AztecAddress.toString()` / the wallet account state. The script rejects bech32-style strings because Aztec SDK `v4.3.0` does not parse them on this code path.

Useful flags:

| Flag/env | Purpose |
| --- | --- |
| `FUNDER_MINTER_PRIVATE_KEY` | Required. Dedicated oxide L1 token minter EOA. Do not reuse `MINTER_PRIVATE_KEY` from the public web faucet. |
| `--relayerUrl` / `BRIDGE_RELAYER_URL` / `RELAYER_URL` | Bridge-relayer URL. Defaults to loopback `http://127.0.0.1:3457`; non-loopback HTTPS URLs require `--allowRemoteRelayer`. |
| `--allowRemoteRelayer` / `ALLOW_REMOTE_RELAYER=1` | Explicitly permit a non-loopback HTTPS relayer. Use only for trusted operator relayers because `/sweep` receives claim-authorizing secret material. |
| `--relayerClientSecret` / `RELAYER_CLIENT_SECRET` / `EXPO_PUBLIC_RELAYER_CLIENT_SECRET` | Sets the `X-Obsidion-Client` header required by staging relayer edge gates. Required for remote relayers. |
| `--l1RpcUrl` / `L1_RPC_URL_TESTNET` / `L1_RPC_URL` | Sepolia RPC. The script checks chain ID `11155111` before reads or mints. |
| `--maxMintUsdc` / `MAX_MINT_USDC` | Per-run cap. Default `10000`. |
| `--stateDir` | Resume-state directory. Default `$XDG_STATE_HOME/obsidion-funder` or `~/.obsidion/funder`. |
| `--yes` | Skip the interactive confirmation after address resolution. |

## Local relayer

Run the relayer yourself on loopback before invoking the funder. For a second operator relayer that does not collide with the main dev stack, use a separate port and database:

```sh
createdb bridge_relayer_funder

cd packages/backend/bridge-relayer
NETWORK=testnet \
PORT=3458 \
DATABASE_URL=postgres://localhost:5432/bridge_relayer_funder \
L1_RPC_URL_TESTNET=https://... \
AZTEC_NODE_URL=https://v4.testnet.rpc.aztec-labs.com \
ADMIN_SECRET_KEY=0x... \
RELAYER_PRIVATE_KEY=0x... \
TEE_BACKEND=remote \
FPC_PASSWORD=... \
pnpm start
```

`pnpm start` runs migrations at boot. The relayer must resolve the same oxide manifest/profile as the funder; the funder fails closed unless the live manifest tuple resolves, but there is no relayer config endpoint to compare token/portal values over HTTP. Keep `OXIDE_ENV_REGISTRY_URL` and `OXIDE_VERSION` overrides identical if you override them.

`GET /health` proves only that the process is reachable. It does not prove that the relayer is out of drain mode, that PasswordFPC is provisioned, or that the portal is unpaused. Relayer startup fails if its active TEE signer is not approved in the assertedToken `approved_signers` map, because otherwise sweep jobs can claim on L2 while recipient PXEs reject the resulting private notes. The funder includes the factory-derived `expectedDepositAddress` in `/sweep`; the relayer recomputes the address from its own token/portal/factory config and fails before deploy if the two differ. For recovery after an already-mined deploy, the relayer asks the deployed factory for the address using the stored job salt before checking bytecode. A draining relayer rejects `POST /sweep` with `503`, which can happen after the mint; use a fresh local relayer and watch its logs.

To use the staging relayer directly, pass the remote-relayer opt-in and the edge client secret from the environment:

```sh
cd packages/backend
FUNDER_MINTER_PRIVATE_KEY=0x... \
EXPO_PUBLIC_RELAYER_CLIENT_SECRET=... \
pnpm fund:testnet 0x1111111111111111111111111111111111111111111111111111111111111111 100 \
  --relayerUrl https://relayer.staging.zk.money \
  --allowRemoteRelayer
```

## Prerequisites

- The funder EOA must be registered as an oxide L1 USDC minter via `addMinter`. If the script reports the EOA is not a minter, the token owner must grant it out-of-band.
- The relayer must have a registered TEE signer. For testnet remote mode, set `TEE_BACKEND=remote` and do not set `TEE_SECP_SK` alongside it.
- Testnet claims need `FPC_PASSWORD` and the matching PasswordFPC deployment. A password/FPC mismatch can make every claim fail.
- The portal must be unpaused. A paused portal can make the L1 sweep path emit no usable `DepositToAztec` event.
- Keep `FUNDER_MINTER_PRIVATE_KEY` in a secret manager or OS keychain, not in a committed `.env`. Rotation is token-owner `removeMinter(old); addMinter(new)`.

## Resume behavior

Before minting, the script writes a single run file containing `{seed, nonce, recipient, amountAtomic, jobId?}` with directory mode `0700` and file mode `0600`. The seed deterministically re-derives the same throwaway stealth keys and sweep fields; the deposit address used for balance and minting is read from the on-chain factory so local bytecode drift cannot point funds at an undeployable address.

On restart with the same recipient and amount, the script re-derives the sweep fields, reads the deployable deposit address from the on-chain factory, and reads `balanceOf(depositAddress)` on Sepolia. If the balance is already at or above the target amount, it skips minting and polls/re-submits the relayer sweep instead of double-minting. If the balance is below the target, it mints only the shortfall. On terminal relayer `done`, including `claimAlreadyNullified=true`, the run file is deleted.

An already-completed run is additive by design: after success the run file is gone, so a later invocation creates a fresh seed and a fresh deposit address.

## Recovery cases

- Mint landed, sweep never posted: rerun the same command. The state file re-derives the same sweep fields, re-reads the factory address, sees the L1 balance, skips duplicate mint, and posts `/sweep`.
- `/sweep` posted, CLI crashed before completion: rerun the same command. The stored `jobId` is polled first; if the relayer lost it, the script posts a replacement sweep. A relayer-side `claimAlreadyNullified=true` is success.
- Funds were minted to the deposit address but the relayer can never claim: anyone can still trigger `StealthDepositFactory.deploy(...)` with the stored sweep fields while the relevant logs remain inside the relayer lookback window, but the result is a bridge attempt, not a refund to the funder. If the TEE/PasswordFPC/portal setup cannot be repaired before the lookback window expires, the funds may be bridged but unclaimable; escalate to the bridge operator.
- Wrong token or dust reached the deposit address: the deterministic refund key can recover from a deployed `StealthDeposit`; it does not undo a valid portal bridge.

The claimed amount is whatever the L1 `Deposit` event records. If multiple mints land at the same CREATE2 address before sweep, they merge into one deposit and the CLI amount is only the reconciliation target.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `Live oxide manifest did not resolve` | Network/manifest access is down, or `OXIDE_ENV_REGISTRY_URL` / `OXIDE_VERSION` is half-set. Do not bypass this with registry token/portal values. |
| `Expected Sepolia chainId 11155111` | The RPC URL is not Sepolia. Fix `L1_RPC_URL_TESTNET` / `--l1RpcUrl` before rerunning. |
| `not registered as an oxide token minter` | Grant the dedicated funder EOA with token-owner `addMinter`. |
| Relayer health fails | Start the loopback relayer, check `PORT`, and keep the funder URL loopback. |
| Job fails during claim | Check relayer logs for TEE signer approval, PasswordFPC, portal pause, and manifest drift. The CLI scrubs long hex strings in forwarded errors, so the relayer logs are the detailed source. |
