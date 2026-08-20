/**
 * The ClaimFPC gas inventory: the gas each sponsorable call costs, cross-checked against the
 * measured table before anything is derived from it.
 *
 * Two consumers, one derivation. The deploy prices these numbers into the whitelist entries'
 * `max_fee` (packages/backend/src/claimFpcConfig.ts adds the fee-per-gas knob); the wallet
 * declares them as a sponsored tx's gas limits (`claimFpcBatchGas`). Because the circuit's
 * `_assert_fee_within_max` bounds `(gas_limits + teardown_gas_limits) x max_fees_per_gas` against
 * the batch's summed budget, the two MUST come from the same numbers: a batch whose declared
 * limits exceed its budgeted gas cannot be proven at any price.
 *
 * Whitelist fee derivation: the entrypoint's own overhead (protocol per-tx gas + the FPC's fixed
 * side effects) is the contract's `CLAIM_FPC_OVERHEAD_GAS`, which the circuit prices at the config's
 * fee-per-gas and charges once per batch — never a deploy input. Each entry budgets the WORST-CASE
 * MARGINAL of its call from the side-effect model (claimFpcGasModel.ts): fixed-shape calls get
 * their exact marginal, spend-bearing calls get the full recursion ladder with publish_da at its
 * capsule ceiling — explicit shapes, no multipliers. The measured table (CLAIM_FPC_GAS_TABLE) is
 * the model's canary: fixed shapes must match it to the gas, worst-case shapes must dominate it,
 * and the publish_da chunking must reproduce the measured claim pair exactly. A missing
 * measurement or a failed cross-check throws where the numbers are used — the deploy's config build
 * and the wallet's first sponsored send alike: measure (CLAIMFPC_GAS_REPORT=1, sdk fpc suites) and
 * fix the model, never guess.
 */
import {
  EMAIL_CLAIM_PUBLIC_CALLS,
  accountSetupEffects,
  authorizeIntentsEffects,
  privateSideEffectGas,
  publishDaEffects,
  recoverAccountEffects,
  recoverAccountSetupEffects,
  sipaBroadcastEffects,
  worstPaylinkClaimMarginal,
  worstPaylinkDepositMarginal,
  worstTransferMarginal,
  worstWithdrawMarginal,
} from "./claimFpcGasModel.js"
import { meterClaimFpcOverheadGas } from "./claimFpcOverhead.js"
import { CLAIM_FPC_GAS_TABLE, type ClaimFpcMeasuredTx } from "./claimFpcGasTable.js"

function measuredTx(key: string): ClaimFpcMeasuredTx {
  const measured = CLAIM_FPC_GAS_TABLE[key]
  if (!measured) {
    throw new Error(
      `ClaimFPC gas table has no measurement "${key}" — regenerate it with ` +
        `CLAIMFPC_GAS_REPORT=1 (packages/sdk fpc test suites) before deploying`,
    )
  }
  return measured
}

function gasSub(a: ClaimFpcMeasuredTx, b: ClaimFpcMeasuredTx, what: string): ClaimFpcMeasuredTx {
  const daGas = a.daGas - b.daGas
  const l2Gas = a.l2Gas - b.l2Gas
  if (daGas < 0 || l2Gas < 0) {
    throw new Error(
      `ClaimFPC gas derivation: negative marginal for ${what} (da=${daGas}, l2=${l2Gas}) — ` +
        `the gas table is inconsistent; re-measure it whole with CLAIMFPC_GAS_REPORT=1`,
    )
  }
  return { daGas, l2Gas }
}
/** A fixed-shape flavor's model must reproduce its measured marginal to the gas. */
function assertModelExact(what: string, model: ClaimFpcMeasuredTx, measured: ClaimFpcMeasuredTx) {
  if (model.daGas !== measured.daGas || model.l2Gas !== measured.l2Gas) {
    throw new Error(
      `ClaimFPC gas model drift for ${what}: model da=${model.daGas} l2=${model.l2Gas}, ` +
        `measured da=${measured.daGas} l2=${measured.l2Gas} — a metering constant or the ` +
        `contract's side effects moved; fix claimFpcGasModel.ts and re-measure the table ` +
        `(CLAIMFPC_GAS_REPORT=1, sdk fpc suites)`,
    )
  }
}

/** A worst-case budget must dominate every measured shape of its flavor, per dimension. */
function assertModelDominates(
  what: string,
  model: ClaimFpcMeasuredTx,
  measured: ClaimFpcMeasuredTx,
) {
  if (model.daGas < measured.daGas || model.l2Gas < measured.l2Gas) {
    throw new Error(
      `ClaimFPC worst-case budget for ${what} (da=${model.daGas}, l2=${model.l2Gas}) does not ` +
        `cover the measured shape (da=${measured.daGas}, l2=${measured.l2Gas}) — the sponsored ` +
        `shape policy in claimFpcGasModel.ts is too tight or the model dropped a side effect`,
    )
  }
}

/**
 * The overhead the circuit charges per batch, verified two ways before anything is derived from it:
 * against the metering constants TS computes the same value from — a mismatch is Noir/TS drift,
 * usually an aztec bump the contract's literal hasn't followed — and against the table, where
 * `sponsor[sipa]` and the subscribe pair give an independent, measurement-only value of the same
 * constant.
 *
 * `declared` is the contract's own `CLAIM_FPC_OVERHEAD_GAS` when the caller can reach the compiled
 * artifact (the deploy does, via `claimFpcOverheadGas()`), and the metering-constant derivation
 * otherwise — a wallet must not pull a megabyte of contract JSON to price a batch, and the two are
 * asserted equal here whenever the artifact value IS supplied.
 */
function verifiedOverheadGas(declared: ClaimFpcMeasuredTx): ClaimFpcMeasuredTx {
  const base = declared
  const metered = meterClaimFpcOverheadGas()
  if (base.daGas !== metered.daGas || base.l2Gas !== metered.l2Gas) {
    throw new Error(
      `ClaimFPC overhead gas drift: CLAIM_FPC_OVERHEAD_GAS charges da=${base.daGas} ` +
        `l2=${base.l2Gas}, the kernel's metering constants give da=${metered.daGas} ` +
        `l2=${metered.l2Gas} — update the global in claim_fpc/src/main.nr, rebuild the artifact, ` +
        "and re-measure the gas table",
    )
  }
  const mSipa = gasSub(
    measuredTx("subscribe[account_setup,sipa_broadcaster.broadcast_sipa]"),
    measuredTx("subscribe[account_setup]"),
    "sipa (subscribe pair)",
  )
  const observed = gasSub(measuredTx("sponsor[sipa_broadcaster.broadcast_sipa]"), mSipa, "base")
  if (observed.daGas !== base.daGas || observed.l2Gas !== base.l2Gas) {
    throw new Error(
      `ClaimFPC overhead gas mismatch: the contract charges da=${base.daGas} l2=${base.l2Gas}, ` +
        `measured da=${observed.daGas} l2=${observed.l2Gas} — protocol metering constants ` +
        `drifted or the gas table is stale; re-measure with CLAIMFPC_GAS_REPORT=1`,
    )
  }
  return base
}

/**
 * All gas budgets the whitelist derives from: the verified base, the fixed-shape marginals
 * (asserted equal to their measured values), and the worst-case spend budgets (asserted to
 * dominate theirs). The deploy prices these into the entries' `max_fee`; the wallet declares them
 * as a batch's gas limits.
 */
export function deriveClaimFpcGasBudgets(
  overheadGas: ClaimFpcMeasuredTx = meterClaimFpcOverheadGas(),
) {
  const base = verifiedOverheadGas(overheadGas)

  // Fixed-shape flavors: the side-effect model must reproduce the measured marginal exactly.
  const mAuth = privateSideEffectGas(authorizeIntentsEffects())
  assertModelExact(
    "authorize_intents",
    mAuth,
    gasSub(measuredTx("sponsor[authorize_intents]"), base, "authorize_intents"),
  )
  const mSipa = privateSideEffectGas(sipaBroadcastEffects())
  assertModelExact(
    "broadcast_sipa",
    mSipa,
    gasSub(measuredTx("sponsor[sipa_broadcaster.broadcast_sipa]"), base, "sipa"),
  )
  const mSetup = privateSideEffectGas(accountSetupEffects())
  assertModelExact(
    "account_setup",
    mSetup,
    gasSub(measuredTx("subscribe[account_setup]"), base, "setup"),
  )
  assertModelExact(
    "account_setup (sipa shape)",
    mSetup,
    gasSub(
      gasSub(
        measuredTx("subscribe[account_setup,sipa_broadcaster.broadcast_sipa]"),
        base,
        "setup+sipa",
      ),
      mSipa,
      "setup (sipa shape)",
    ),
  )

  const mRecover = privateSideEffectGas(recoverAccountEffects())
  assertModelExact(
    "recover_account",
    mRecover,
    gasSub(measuredTx("sponsor[alpha_account.recover_account]"), base, "recover_account"),
  )
  const mRecoverSetup = privateSideEffectGas(recoverAccountSetupEffects())
  assertModelExact(
    "recover_account_setup",
    mRecoverSetup,
    gasSub(
      measuredTx("subscribe[alpha_account.recover_account_setup]"),
      base,
      "recover_account_setup",
    ),
  )

  // publish_da chunking canary: the measured claim pair differs by exactly the floor payload
  // (1 created note, 1 required nullifier, no withdrawals).
  assertModelExact(
    "publish_da floor (claim pair)",
    privateSideEffectGas(
      publishDaEffects({ teeNotes: 1, requiredNullifiers: 1, withdrawalMessageHashes: 0 }),
    ),
    gasSub(
      measuredTx("sponsor[authorize_intents,paylink_direct.claim,oxide_token.publish_da]"),
      measuredTx("sponsor[authorize_intents,paylink_direct.claim]"),
      "publish_da floor",
    ),
  )

  // Spend-bearing flavors: worst-case shape budgets, publish_da leg included (it never runs apart
  // from the op feeding it, so the pair is budgeted as one and its own entry is zero). Each must
  // dominate the measured shape of the same batch.
  const teeOpMeasured = (key: string) => gasSub(gasSub(measuredTx(key), base, key), mAuth, key)
  const mTransfer = worstTransferMarginal()
  assertModelDominates(
    "oxide_token.transfer",
    mTransfer,
    teeOpMeasured("sponsor[authorize_intents,oxide_token.transfer,oxide_token.publish_da]"),
  )
  const mWithdraw = worstWithdrawMarginal()
  assertModelDominates(
    "oxide_token.withdraw",
    mWithdraw,
    teeOpMeasured("sponsor[authorize_intents,oxide_token.withdraw,oxide_token.publish_da]"),
  )
  const mPaylinkDeposit = worstPaylinkDepositMarginal()
  assertModelDominates(
    "paylink_direct.deposit",
    mPaylinkDeposit,
    teeOpMeasured("sponsor[authorize_intents,paylink_direct.deposit,oxide_token.publish_da]"),
  )
  const mPaylinkClaim = worstPaylinkClaimMarginal(
    measuredTx("sponsor[authorize_intents,paylink_direct.claim]"),
    base,
    mAuth,
  )
  assertModelDominates(
    "paylink_direct.claim",
    mPaylinkClaim,
    teeOpMeasured("sponsor[authorize_intents,paylink_direct.claim,oxide_token.publish_da]"),
  )
  // Email claim: identical structural spend, one more enqueued public call (assert_valid) and its
  // own AVM residual — solved from the measured bare email claim tx.
  const mPaylinkEmailClaim = worstPaylinkClaimMarginal(
    measuredTx("sponsor[authorize_intents,paylink_email.claim]"),
    base,
    mAuth,
    EMAIL_CLAIM_PUBLIC_CALLS,
  )
  assertModelDominates(
    "paylink_email.claim",
    mPaylinkEmailClaim,
    teeOpMeasured("sponsor[authorize_intents,paylink_email.claim,oxide_token.publish_da]"),
  )

  return {
    base,
    mAuth,
    mSipa,
    mSetup,
    mRecover,
    mRecoverSetup,
    mTransfer,
    mWithdraw,
    mPaylinkDeposit,
    mPaylinkClaim,
    mPaylinkEmailClaim,
  }
}
