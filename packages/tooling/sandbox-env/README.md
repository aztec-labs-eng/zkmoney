# Sandbox environment

`@obsidion/sandbox-env` stands up the local sandbox around the Obsidion services: the Oxide L1 stack, the Obsidion contracts, funding, and the generated manifest and `.env.sandbox` files the services boot from. It also holds the local stand-ins for services Oxide hosts in production: `mock-oxide-tee/`, `resolver-service/` and `oxide-relayer/`. `pnpm sandbox:up` at the repo root drives all of it.

The [`run` skill](../../../.claude/skills/run/SKILL.md) is the runbook: bring-up, the stack's internals, wallet flows, migrations, Savings and vault holdings, a mainnet fork and troubleshooting.

## ETH

`pnpm sandbox:up` deploys ETH as a bridge of the sandbox deployment, laid out as mainnet's. The manifest names it in two places:

- `brg-weth-sandbox`, in the deployment's `bridges`. Its `token` is a WETH9: `deposit()` wraps ETH and `withdraw()` unwraps it. Its `portal` comes from the deployment's `PortalFactory` with a `TX_AMOUNT_CAP` of 3 WETH, and `l2Token` is its private token. Like every bridge it has its own `plainWithdrawalExecutor`.
- `fea-multistep-sandbox`, in its `features`. `contracts.multiStepExecutor` and `contracts.wethAdapter` are the executor and the adapter that unwraps this WETH. `variables.wethAddress` is the WETH and `variables.wethCodeHash` its code hash. A withdrawal as ETH names the `MultiStepExecutor` in its burn: a Portal pays any executor a burn names.

The forwarding table's WETH row takes deposit SIPAs alone, with no beneficiary fee and a sweep tip of 0.0001 WETH. The relayer accepts WETH as a payout token and the resolver watches it.

The sandbox profile lists the bridge as the investing asset `eth`, from `packages/backend/config-service/sandbox-invest.json`: `portals.invest`, `invest` and `investCopy`. Its `portals.main` names the DAI portal alone, so Main offers no WETH deposit.

`OXIDE_SANDBOX_WETH=0 pnpm sandbox:up` leaves the bridge out, and the profile then lists no investing asset. The old path (a portal roll, a deploy that adopts shared contracts, a mainnet fork and the E2E world) has no WETH bridge.

### Fund an account with WETH

WETH has no mint, so every funding command wraps anvil ETH. A SIPA wraps native ETH only on chain id 1, so on the sandbox a deposit is WETH sent to the deposit address.

```shell
# From packages/tooling/sandbox-env: deposit over the WETH Portal to the Holdings CLI's account.
pnpm holdings account create
pnpm holdings account fund --amount 0.5 --bridge weth
pnpm holdings account balance --bridge weth   # weth: 0.5 WETH

# From the repo root: send WETH to a wallet's deposit address, which the relayer sweeps.
pnpm fund:sipa --tag <handle> --asset WETH --amount 0.5
pnpm fund:sipa --sipa <deposit address> --asset WETH --amount 0.5

# From the repo root: give an L1 address 1 WETH, or TRANSFER_AMOUNT base units.
pnpm transfer:anvil -- 0xRecipient --asset WETH
```

A sweep credits the SIPA's whole balance less the tip, and the Portal refuses a credit above its cap. `fund:sipa` refuses an amount that would leave more than 3.0001 WETH in the SIPA.
