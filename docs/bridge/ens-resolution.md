---
title: "ENS Resolution on Sepolia: Architecture & Integration Guide"
---
# ENS Resolution on Sepolia: Architecture & Integration Guide

> **RETIRED (2026-07-03).** This document describes the decommissioned
> CREATE2 stealth / ens-gateway architecture. The packages it covers are
> deleted from this branch. The pre-deletion record and commits containing the removed
> code are listed in Sources. The deployed legacy
> instances keep serving legacy-branch builds (owner scope). Kept for
> historical reference only.

## Overview

This document explains how ENS name resolution works end-to-end for the zk.money wallet
on Sepolia, what contracts are involved, and how to integrate resolution into frontend
and mobile clients.

## ENS registry requirement

**No.** The canonical ENS Registry is already deployed on Sepolia at:

```
0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e
```

This is the same address on mainnet, Sepolia, and all other networks. It is maintained by
the ENS team. You register your `.test` domain through this existing registry.

Deploy these components:

| Contract | Purpose | Deployed by |
|----------|---------|-------------|
| `ObsidionStealthResolver` | Custom ENSIP-10 resolver with CCIP-Read | ENS deploy script |
| L1 bridge contracts | MockERC20, Portal, Factory | Bridge deploy script |

Do not deploy these components:

| Contract | Why |
|----------|-----|
| ENS Registry | Already on Sepolia at canonical address |
| TestRegistrar | Already on Sepolia, manages `.test` TLD |
| UniversalResolver | Not needed — clients call your resolver directly |

## Domain hierarchy

After running the Sepolia deploy scripts, the ENS registry looks like this:

```
ENS Registry (0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e)
│
├── .test                      ← owned by TestRegistrar (pre-existing)
│   └── obsidion.test          ← owned by your deployer (registered via TestRegistrar)
│       └── zk.obsidion.test   ← owned by your deployer, resolver = ObsidionStealthResolver
│           ├── alice.zk.obsidion.test   ← not in registry (resolved dynamically)
│           ├── bob.zk.obsidion.test     ← not in registry (resolved dynamically)
│           └── *.zk.obsidion.test       ← any name, resolved by ENSIP-10 wildcard
```

Individual usernames such as `alice` and `bob` are not registered in the ENS registry.
The resolver is set on `zk.obsidion.test`, and it handles all subdomains dynamically
via ENSIP-10 wildcard resolution. The gateway server returns addresses from its records.

## Connecting the Domain to the Resolver

The deploy script performs these steps:

```
1. registry.setSubnodeOwner(namehash("obsidion.test"), labelhash("zk"), deployer)
   → Creates zk.obsidion.test, owned by deployer

2. registry.setResolver(namehash("zk.obsidion.test"), resolverAddress)
   → Points zk.obsidion.test to your ObsidionStealthResolver contract
```

After this, any ENS-aware client querying `*.zk.obsidion.test` will be directed to your
resolver contract, which triggers the CCIP-Read flow to your gateway server.

## Resolution sequence

When a client resolves `alice.zk.obsidion.test`, these steps run:

```
┌─────────┐    ┌──────────────┐    ┌───────────────────────┐    ┌─────────────┐
│  Client  │    │ ENS Registry │    │ StealthResolver (L1)  │    │ Gateway API │
│  (viem)  │    │  (Sepolia)   │    │  (your contract)      │    │ (your server)│
└────┬─────┘    └──────┬───────┘    └───────────┬───────────┘    └──────┬──────┘
     │                  │                        │                       │
     │ 1. resolver(     │                        │                       │
     │    namehash(     │                        │                       │
     │    "zk.obsidion  │                        │                       │
     │    .test"))      │                        │                       │
     │ ────────────────>│                        │                       │
     │                  │                        │                       │
     │ <── resolver addr│                        │                       │
     │                  │                        │                       │
     │ 2. resolve(dnsEncode("alice.zk..."), calldata)                    │
     │ ─────────────────────────────────────────>│                       │
     │                                           │                       │
     │ <── revert OffchainLookup(urls, callData) │                       │
     │                                           │                       │
     │ 3. GET /ccip/{sender}/{data}              │                       │
     │ ─────────────────────────────────────────────────────────────────>│
     │                                           │                       │
     │                                           │  Generate stealth addr│
     │                                           │  Sign response        │
     │                                           │                       │
     │ <── { data: abi.encode(addr, expires, sig) } ────────────────────│
     │                                           │                       │
     │ 4. resolveWithProof(response, extraData)  │                       │
     │ ─────────────────────────────────────────>│                       │
     │                                           │                       │
     │                                    Verify signature               │
     │                                    Check expiry                   │
     │                                           │                       │
     │ <── stealth deposit address ──────────────│                       │
     │                                           │                       │
```

**Viem handles steps 1–4.** The client calls `readContract()`, and viem returns the stealth deposit
address. The client does not need separate CCIP-Read code.

## Contract called by the frontend

The frontend calls `ObsidionStealthResolver.resolve()`. Viem handles the rest.

```typescript
import { createPublicClient, http, namehash, encodeFunctionData } from "viem"
import { sepolia } from "viem/chains"

const client = createPublicClient({
  chain: sepolia,
  transport: http(SEPOLIA_RPC_URL),
})

// Step 1: Look up which resolver handles zk.obsidion.test
const resolverAddress = await client.readContract({
  address: "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e", // ENS Registry
  abi: ENSRegistryAbi,
  functionName: "resolver",
  args: [namehash("zk.obsidion.test")],
})

// Step 2: Call resolve() — viem auto-handles CCIP-Read
const IExtendedResolverAbi = [
  {
    name: "resolve",
    type: "function",
    inputs: [
      { name: "name", type: "bytes" },
      { name: "data", type: "bytes" },
    ],
    outputs: [{ name: "", type: "bytes" }],
    stateMutability: "view",
  },
] as const

// addr(bytes32) selector for address resolution
const addrCallData = encodeFunctionData({
  abi: [{ name: "addr", type: "function", inputs: [{ name: "node", type: "bytes32" }], outputs: [{ name: "", type: "address" }], stateMutability: "view" }],
  functionName: "addr",
  args: [namehash("alice.zk.obsidion.test")],
})

const result = await client.readContract({
  address: resolverAddress,
  abi: IExtendedResolverAbi,
  functionName: "resolve",
  args: [dnsEncodeName("alice.zk.obsidion.test"), addrCallData],
  // viem sees the OffchainLookup revert and auto-handles CCIP-Read:
  //   1. Fetches from gateway URL
  //   2. Calls resolveWithProof() with the signed response
  //   3. Returns the final result
})

// Decode the stealth deposit address
const [depositAddress] = decodeAbiParameters([{ type: "address" }], result)
```

If you already know the resolver address from the Sepolia deployment output, you can
skip step 1 and call the resolver directly.

### Simpler: Use viem's built-in ENS resolution

If the ENS resolution is set up correctly, viem can resolve names natively:

```typescript
const address = await client.getEnsAddress({
  name: "alice.zk.obsidion.test",
})
```

This works because viem automatically:
1. Queries the ENS registry for the resolver
2. Detects ENSIP-10 support
3. Handles CCIP-Read automatically

## Two Resolution Paths: L1 Stealth vs L2 Tag

The zk.money wallet has two different ways to resolve a recipient:

| | L1 Stealth (ENS CCIP-Read) | L2 Tag (direct API) |
|---|---|---|
| **Input** | ENS name: `alice.zk.obsidion.test` | Tag: `@alice` |
| **Output** | Fresh stealth deposit address (L1) | Static L2 address |
| **Privacy** | Each resolution = different address | Same address every time |
| **How** | On-chain resolver + gateway | HTTP GET to `/resolve-l2/{tag}` |
| **Use case** | L1 deposits via stealth addresses | L2 private transfers |
| **Contract** | ObsidionStealthResolver on Sepolia | None (direct API call) |
| **Frontend code** | `client.readContract({ resolve(...) })` | `tagService.resolveL2(tag)` |

The **mobile app currently uses L2 tags** for the payment flow (via `TagService.resolveL2()`).
L1 stealth resolution via ENS is for the deposit/bridging flow where external wallets send
funds to a stealth address on L1.

## Deep-link input

**Pass the tag/username, not the address.** Here is why:

### For L2 payments (tag-based):
- Pass the **tag** (e.g., `alice` or `@alice`)
- The app resolves it to an L2 address via the gateway API at payment time
- Tags can be updated (retired + successor), so resolving at payment time ensures
  you always get the current address

### For L1 stealth deposits (ENS-based):
- Pass the **ENS name** (e.g., `alice.zk.obsidion.test`)
- The app resolves it to a fresh stealth deposit address at deposit time
- Each resolution produces a **different address** because stealth addresses are intended for
  single use. Caching or passing a resolved address would allow reuse and reduce privacy.

### Reason to pass the ENS name
1. **Stealth addresses are single-use** — a resolved L1 stealth address should only be
   used once. If you deeplink with a resolved address, it could be reused accidentally.
2. **L2 addresses can change** — if a user retires their tag and creates a new one,
   the old L2 address may no longer be monitored.
3. **Human readability** — `alice.zk.obsidion.test` is meaningful; `0x7a3b...` is not.

### Deeplink format recommendation:
```
obsidion://pay?to=alice
obsidion://pay?to=alice.zk.obsidion.test
```

The app determines the resolution path based on the format:
- Contains `.` → treat as ENS name → resolve via CCIP-Read
- No `.` → treat as tag → resolve via `/resolve-l2/{tag}`

## Gateway Server Requirements

For CCIP-Read to work, your ENS gateway must be **publicly reachable** over HTTPS.
This is because any client resolving the ENS name (MetaMask, viem, ethers.js) will
fetch from the gateway URL that was encoded in the resolver contract constructor.

The gateway URL is set at deployment:
```
GATEWAY_URL=https://your-gateway.example.com/{sender}/{data}
```

The `{sender}` and `{data}` placeholders are filled in by the client library automatically.

### Gateway endpoints used in resolution:
- `GET /ccip/:sender/:data` — CCIP-Read handler (called by viem/ethers automatically)
- `POST /register` — Register a user with stealth keys (called by your app)

## .test Domain Expiry

`.test` domains on Sepolia expire after **4 weeks**. After expiry:
- ENS resolution will stop working
- Re-register by running `pnpm deploy:sepolia` again or by running only the registration step
- The resolver contract remains deployed, only the ENS name mapping needs renewal

## Summary

| Question | Answer |
|----------|--------|
| Deploy own ENS registry? | No — use canonical Sepolia registry |
| What contract resolves names? | Your `ObsidionStealthResolver` |
| How do subdomains work? | ENSIP-10 wildcard — resolver handles all `*.zk.obsidion.test` dynamically |
| What does the frontend call? | `resolver.resolve()` via viem (CCIP-Read is automatic) |
| Pass name or address in deeplinks? | Pass the **name/tag** — resolve at payment/deposit time |
| Does the gateway need to be public? | Yes — HTTPS, reachable by any ENS client |

## Sources

- [Decommission record](./DECOMMISSIONED.md)
- [Historical Sepolia ENS deployment script](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/scripts/deploy-sepolia.ts)
- [Historical CCIP-Read route](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/routes/resolve.ts)
- [Historical stealth-address service](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/services/StealthAddressService.ts)
- [Historical gateway signing service](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/backend/ens-gateway/src/services/SigningService.ts)
- [Historical L1 stealth resolver](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/contracts/ObsidionStealthResolver.sol)
- [Historical Sepolia bridge deployment output](https://github.com/aztec-labs-eng/obsidion-wallet/blob/be8b7d0b93cba9646a5e25a6031ea93fdd964d33/packages/l1-bridge/sepolia-deployment.json)
