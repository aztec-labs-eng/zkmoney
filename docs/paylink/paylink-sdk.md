# Paylink SDK Architecture

`PaylinkService` is the client-side **façade** that orchestrates the whole
paylink lifecycle — commitment, deposit, link generation, claim, refund, and
status — on top of a small **per-flavour pattern** (a processor and a claim
service per flavour) layered over shared submit/storage infrastructure.

This doc is for someone working *in* the SDK: how the pieces fit, and how to add
a new flavour. For the user-facing lifecycle see [`paylinks.md`](paylinks.md);
for the layers it calls into see [`paylink-contracts.md`](paylink-contracts.md),
[`zkjwt-circuit.md`](zkjwt-circuit.md), and [`paylink-storage.md`](paylink-storage.md).

> Source of truth: `packages/sdk/src/services/PaylinkService.ts` and
> `packages/sdk/src/services/paylink/*` (processors, claim services, factory,
> submit helpers, types).

## 1. The façade

`PaylinkService` exposes the operations and delegates the flavour-specific parts:

| Method                              | Responsibility                                  | Delegates to                                            |
| ----------------------------------- | ----------------------------------------------- | ------------------------------------------------------- |
| `computeCommitmentHash(type, input)`| identity commitment for a flavour               | `PaylinkProcessorFactory` → processor                   |
| `createPaylinkContract(args, flavor)`| instantiate + fund the escrow (the deposit)     | processor + `buildTeeOperation` + `paylinkDepositSubmit`|
| `generatePaymentLink(params)`       | AES-encrypt, store the blob, build the URL      | `PaylinkStorageClient`                                  |
| `parsePaylinkUrl(url)` *(static)*   | fetch, recompute hash, decrypt                  | `PaylinkStorageClient`                                  |
| `claimPaylink(type, …)`             | route a claim to the right flavour              | `getClaimService(type)` → `ClaimService`                |
| `refundPaylink(…)`                  | refund (flavour-agnostic)                       | `preparePaylinkClaimSubmit`                             |
| `isPaylinkClaimed(type, initHash, secret)` | claim/refund status                      | nullifier-tree query (see contracts §7)                 |
| `consumeNote(escrow, ciphertext, txHash)` | deliver the off-chain note to the escrow   | `escrow.offchain_receive`                               |
| `computeNonce(preimage, address)` *(static)* | OIDC nonce for email claims            | `Poseidon2`                                             |

## 2. The per-flavour pattern

Each flavour plugs in at **two** extension points, keyed by `ContractName`
(`DEFAULT_CONTRACTS.paylink{Direct,Email,ZKPName,Twitter}`):

| Flavour   | `ContractName`   | Processor                | Claim service               |
| --------- | ---------------- | ------------------------ | --------------------------- |
| direct    | `paylinkDirect`  | `DirectPaylinkProcessor` | `PaylinkDirectClaimService` |
| email     | `paylinkEmail`   | `EmailPaylinkProcessor`  | `PaylinkEmailClaimService`  |
| zkpName   | `paylinkZKPName` | `NamePaylinkProcessor`   | `PaylinkZKPNameClaimService`|
| twitter   | `paylinkTwitter` | `TwitterPaylinkProcessor`| `PaylinkTwitterClaimService`|

### Processor — the *create* side

`BasePaylinkProcessor` (abstract) owns everything needed to commit to an identity
and deploy the escrow:

```ts
abstract computeCommitmentHash(input?: CommitmentInput): Promise<FieldLike>
abstract getContractName(): ContractName
abstract getConstructorArgs(args: PaylinkConstructorArgs): unknown[]
abstract prepareClaimInputs(proof: ClaimInput): Promise<unknown>
```

Processors are **stateless and cached** by `PaylinkProcessorFactory.create(type)`
(a `Map<ContractName, BasePaylinkProcessor>` with a `switch`).

### Claim service — the *claim* side

`ClaimService.claimPayment(contractInstance, proof, recipient, submitContext, options?)`
builds the flavour-specific `claim(...)` interaction (the verifier args) and
defers submission to the shared helper. Selection is a `switch` in
`PaylinkService.getClaimService(type)` — note the **asymmetry**: processors come
from a *cached factory*, claim services are *instantiated per call*.

> **Refund has no per-flavour service.** Every contract shares the same
> `refund_pre_claim` / `refund_post_claim` signature, so `PaylinkService.refundPaylink`
> builds the interaction itself and routes straight through the shared submit
> helper.

## 3. Shared infrastructure

- **`preparePaylinkClaimSubmit`** (`paylinkClaimSubmit.ts`) — the one submit path
  for **claim and refund**. It resolves the fee method, builds the
  paylink-flavoured spend-metadata resolver (from `paylinkSecret` +
  `paylinkInstance` + `depositTxHash`), and wraps the interaction as a TEE
  `outerCall` via `buildTeeOperation` so the inner `transfer(escrow → recipient)`
  ships with the capsules `validate_note` needs and the escrow address in
  `additionalScopes`. Returns `{ initFn, buildResult, sendOptions }` for the
  caller's `sendAndWait`.
- **Deposit is the exception** — `createPaylinkContract` calls `buildTeeOperation`
  directly and dispatches via `wallet.sendTx + onProven` (not the claim helper),
  because it must synchronously extract the off-chain note ciphertext from the
  proven tx. Helper: `paylinkDepositSubmit.ts`.
- **`ClaimSubmitContext`** — the bag the router builds once and threads into the
  helper: `{ tokenService, teeSigner, paylinkSecret, paylinkInstance, depositTxHash, feePaymentMethod? }`.
- **`PaylinkStorageClient`** — the link-blob HTTP client (see
  [`paylink-storage.md`](paylink-storage.md)).

## 4. Lifecycle at the SDK layer

```
create:  computeCommitmentHash ─► createPaylinkContract ─► (deposit tx, ciphertext)
share:   generatePaymentLink ──► PaylinkStorageClient.store ──► claim.zk.money/{hash}#{key}
claim:   parsePaylinkUrl ─► getClaimService(type).claimPayment ─► preparePaylinkClaimSubmit ─► sendAndWait
refund:  refundPaylink ─► preparePaylinkClaimSubmit ─► sendAndWait
status:  isPaylinkClaimed (nullifier-tree query, needs only the link-derived address)
```

## 5. Adding a new flavour

The pattern is designed so a flavour is additive. Concretely:

1. **Contract** — add the Noir escrow under `packages/contracts/contracts/paylink/`
   reusing the `paylink_note` library (deposit-as-initializer + a flavour-specific
   `claim`). See [`paylink-contracts.md`](paylink-contracts.md).
2. **`ContractName`** — register it in `DEFAULT_CONTRACTS` (`@obsidion/contracts`).
3. **Processor** — add a `BasePaylinkProcessor` subclass and a `case` in
   `PaylinkProcessorFactory.create` + `getSupportedTypes`.
4. **Claim input type** — add the input shape to `@obsidion/core/types` (or to
   `paylink/types.ts` if it carries a proof that pulls in heavy deps) and extend
   the `ClaimInput` union.
5. **Claim service** — implement `ClaimService` and add a `case` in
   `PaylinkService.getClaimService`.
6. **Refund** — nothing to do; it is flavour-agnostic (§2).

Steps 3 and 5 are the two extension points; everything else (deposit, link
storage, refund, status, TEE submit) is shared.

## 6. Layering

This all lives in `@obsidion/sdk` because it originates **contract method calls**
(deposit / claim / refund). Two known exceptions flagged in the root `CLAUDE.md`
"Pending follow-ups": `PaylinkStorageClient` is a pure HTTP client that logically
belongs in `@obsidion/front-core`, and the pure-data paylink types have already
been moved down to `@obsidion/core/types` (re-exported here for back-compat).

## 7. Key files

| Area                | Path                                                                |
| ------------------- | ------------------------------------------------------------------- |
| Façade / router     | `packages/sdk/src/services/PaylinkService.ts`                       |
| Processor base      | `packages/sdk/src/services/paylink/processors/BasePaylinkProcessor.ts` |
| Processors          | `packages/sdk/src/services/paylink/processors/*PaylinkProcessor.ts` |
| Processor factory   | `packages/sdk/src/services/paylink/PaylinkProcessorFactory.ts`      |
| Claim service iface | `packages/sdk/src/services/paylink/types.ts` (`ClaimService`)       |
| Claim services      | `packages/sdk/src/services/paylink/claimServices/Paylink*ClaimService.ts` |
| Submit helpers      | `packages/sdk/src/services/paylink/paylink{Claim,Deposit}Submit.ts` |
| Storage client      | `packages/sdk/src/services/paylink/PaylinkStorageClient.ts`         |
| Shared types        | `packages/sdk/src/services/paylink/types.ts` + `@obsidion/core/types` |
