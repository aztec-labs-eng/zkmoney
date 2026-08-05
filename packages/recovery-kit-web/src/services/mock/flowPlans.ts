import type {
  DepositAsset,
  Environment,
  FlowPlan,
  NoteBalanceAsset,
  PaylinkAsset,
  RecoverableAsset,
  RecoveryAction,
  WithdrawalAsset,
} from "../../domain"
import { envDisplayName, formatAmount } from "../../domain"

type PlanBase = Pick<FlowPlan, "action" | "envId" | "details">

/** All the copy the 4-step template renders, per action. A real SubmissionService would derive
 * this from the manifest entry and live chain state; the mock hardcodes honest placeholders. */
export function buildFlowPlan(
  asset: RecoverableAsset,
  env: Environment,
  action: RecoveryAction,
): FlowPlan {
  const base: PlanBase = {
    action,
    envId: env.id,
    details: [
      { label: "Environment", value: envDisplayName(env) },
      { label: "Portal", value: env.portalName },
      { label: "Amount", value: formatAmount(asset.amount, asset.tokenSymbol) },
      { label: "Item", value: asset.id },
    ],
  }
  switch (asset.kind) {
    case "deposit":
      return depositPlan(asset, action, base)
    case "withdrawal":
      return withdrawalPlan(asset, base)
    case "balance":
      return balancePlan(asset, base)
    case "paylink":
      return paylinkPlan(asset, action, base)
  }
}

function depositPlan(asset: DepositAsset, action: RecoveryAction, base: PlanBase): FlowPlan {
  const amount = formatAmount(asset.amount, asset.tokenSymbol)
  const method = action.exit ?? asset.exits[0]?.method
  switch (method) {
    case "sipa-recover":
      return {
        ...base,
        title: `Recover ${amount} back to L1`,
        needs: [
          "Your passkey or imported master secret (signs with the deposit's stealth key)",
          "An L1 wallet with a little ETH for gas, if you self-submit",
        ],
        happens: [
          "Sign a sipa.recover authorization with the stealth key",
          "Submit it to the registry on L1",
          `The full ${amount} returns to your L1 address`,
        ],
        duration: "About a minute",
        cost: { self: "L1 gas only (~0.004 ETH)", relayer: `0.5 ${asset.tokenSymbol} tip` },
        worstCase:
          "Nothing is lost. A failed submission leaves the deposit exactly where it is; retry any time.",
        submissionChoice: true,
      }
    case "sweep":
      return {
        ...base,
        title: `Sweep ${amount} forward to L2`,
        needs: ["Your passkey or imported master secret"],
        happens: [
          "Sign a sweep authorization",
          "The deposit moves into the portal escrow",
          "It becomes claimable in your L2 wallet",
        ],
        duration: "A few minutes (waits for L2 inclusion)",
        cost: { self: "Sweep fee taken from the deposit" },
        worstCase: "The deposit stays recoverable to L1 at every step.",
        submissionChoice: false,
      }
    case "claim":
      return {
        ...base,
        title: `Claim ${amount} on L2`,
        needs: ["Your passkey or imported master secret", "Live L2 access for this environment"],
        happens: ["Sign the claim with your account key", "The message mints your notes on L2"],
        duration: "A few minutes (waits for L2 inclusion)",
        cost: { self: "L2 fees via the configured FPC" },
        worstCase: "The claim stays available; nothing expires while the message is absorbed.",
        submissionChoice: false,
      }
    case "top-up-and-sweep":
      return {
        ...base,
        title: `Top up and sweep ${amount}`,
        needs: ["An L1 wallet holding the same token, to top the balance up over the sweep fee"],
        happens: [
          "Top up the deposit balance above the sweep fee",
          "Sweep the combined balance into the portal escrow",
        ],
        duration: "About two minutes",
        cost: { self: "The top-up amount plus L1 gas" },
        worstCase: "The topped-up balance stays recoverable to L1 like any other deposit.",
        submissionChoice: false,
      }
    case "refund-bundle":
      return {
        ...base,
        title: `Refund ${amount} from the frozen portal`,
        needs: [
          "Your passkey or imported master secret",
          "Browser proving (takes a few minutes)",
          "A TEE co-signature (fetched automatically)",
        ],
        happens: [
          "Build the refund proof in your browser",
          "Collect the TEE co-signature",
          "Emit a refund bundle for relayers, or self-submit it to L1",
        ],
        duration: "A few minutes, mostly proving",
        cost: { self: "L1 gas only (~0.005 ETH)", relayer: `1 ${asset.tokenSymbol} tip` },
        worstCase:
          "The refund is idempotent. If anything fails part-way, re-running counts finished parts as success.",
        submissionChoice: true,
      }
    default:
      throw new Error(`Deposit ${asset.id} has no recovery action`)
  }
}

function withdrawalPlan(asset: WithdrawalAsset, base: PlanBase): FlowPlan {
  const amount = formatAmount(asset.amount, asset.tokenSymbol)
  return {
    ...base,
    title: `Finalize ${amount} on L1`,
    needs: [
      "The finalization hints (already gathered from the snapshot)",
      "An L1 wallet with a little ETH for gas, if you self-submit",
    ],
    happens: [
      "Submit the finalization to the portal on L1",
      `The portal releases ${amount} to your L1 address`,
    ],
    duration: "About a minute",
    cost: {
      self: "L1 gas only (~0.003 ETH)",
      relayer: `${asset.processorTip} ${asset.tokenSymbol} tip`,
    },
    worstCase: "The burn stays finalizable forever; a failed submission can simply be retried.",
    submissionChoice: true,
  }
}

function balancePlan(asset: NoteBalanceAsset, base: PlanBase): FlowPlan {
  const amount = formatAmount(asset.amount, asset.tokenSymbol)
  if (asset.noteStatus === "frozen") {
    const cap = asset.refundCapPerBatch ?? asset.amount
    return {
      ...base,
      title: `Refund ${amount} of frozen notes`,
      needs: [
        "Snapshot access (first sync takes longer)",
        "Browser proving (WASM PXE)",
        "A TEE co-signature per batch",
      ],
      happens: [
        "Reconcile your notes against L1 truth",
        `Split into ${asset.batchesTotal ?? 1} batches under the ${cap} ${asset.tokenSymbol} cap`,
        "Prove and submit each batch; already-refunded batches count as success",
      ],
      duration: "Several minutes, mostly proving",
      cost: { self: "L1 gas per batch", relayer: `0.5 ${asset.tokenSymbol} tip per batch` },
      worstCase:
        "Batches are independent and idempotent. A failed batch can be retried without touching the others.",
      submissionChoice: true,
    }
  }
  return {
    ...base,
    title: `Withdraw ${amount} to L1`,
    needs: ["Live L2 access for this environment", "A working FPC to pay L2 fees"],
    happens: [
      `Initiate a withdrawal for all ${asset.noteCount} spendable notes`,
      "Wait for the burn to become finalizable",
      "Finalize on L1 (appears under Withdrawals)",
    ],
    duration: "A few minutes plus L2 inclusion",
    cost: { self: "L2 fees via the configured FPC" },
    worstCase: "Notes stay spendable until the burn lands; nothing is at risk in between.",
    submissionChoice: false,
  }
}

function paylinkPlan(asset: PaylinkAsset, action: RecoveryAction, base: PlanBase): FlowPlan {
  const amount = formatAmount(asset.amount, asset.tokenSymbol)
  const refund = action.exit === "refund" || (action.exit == null && asset.role === "creator")
  if (refund) {
    return {
      ...base,
      title: `Refund your ${amount} paylink`,
      needs: ["The tagging secret (derived from your account)", "Live L2 access"],
      happens: ["Sign the refund with the tagging secret", "The escrowed amount returns to you"],
      duration: "A few minutes (waits for L2 inclusion)",
      cost: { self: "L2 fees via the configured FPC" },
      worstCase: "The paylink stays refundable; a failed attempt changes nothing.",
      submissionChoice: false,
    }
  }
  return {
    ...base,
    title: `Claim the ${amount} paylink`,
    needs: ["The paylink itself (the fragment carries the claim inputs)", "Live L2 access"],
    happens: ["Sign the claim", `${amount} lands in your wallet on this environment`],
    duration: "A few minutes (waits for L2 inclusion)",
    cost: { self: "L2 fees via the configured FPC" },
    worstCase: "The link stays claimable until its expiry; a failed attempt changes nothing.",
    submissionChoice: false,
  }
}
