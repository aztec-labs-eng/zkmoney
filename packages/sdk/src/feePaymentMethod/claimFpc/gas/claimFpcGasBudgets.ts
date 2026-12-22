import {
  authorizeIntentsEffects,
  firstDepositTxGas,
  giftVoucherEffects,
  linkAnnounceEffects,
  noticeboardPostEffects,
  mergeEffects,
  operationAvmExecutionGas,
  operationBroadcastMarginal,
  paylinkClaimTxGas,
  privateSideEffectGas,
  publicSideEffectGas,
  registrationGateEffects,
  sipaNotifyEffects,
  worstPaylinkClaimMarginal,
  worstPaylinkClaimToL1Marginal,
  worstPaylinkClaimWithWithdrawalMarginal,
  worstPaylinkDepositMarginal,
  worstPaylinkEmailClaimMarginal,
  worstPaylinkEmailClaimToL1Marginal,
  worstGiftVoucherMarginal,
  worstPublishDaMarginal,
  worstTransferMarginal,
  worstWithdrawMarginal,
  MAX_WITHDRAWAL_RECOVERY_CHUNKS,
} from "./claimFpcGasModel.js"
import { meterClaimFpcOverheadGas } from "./claimFpcOverhead.js"
import { CLAIM_FPC_GAS_TABLE, type ClaimFpcMeasuredTx } from "./claimFpcGasTable.js"

const RELEASE = "broadcaster.broadcast_l1_operation_2k"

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

const gasAdd = (a: ClaimFpcMeasuredTx, b: ClaimFpcMeasuredTx): ClaimFpcMeasuredTx => ({
  daGas: a.daGas + b.daGas,
  l2Gas: a.l2Gas + b.l2Gas,
})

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

function assertBudgetCovers(what: string, model: ClaimFpcMeasuredTx, measured: ClaimFpcMeasuredTx) {
  if (model.daGas < measured.daGas || model.l2Gas < measured.l2Gas) {
    throw new Error(
      `ClaimFPC worst-case budget for ${what} (da=${model.daGas}, l2=${model.l2Gas}) does not ` +
        `cover the measured shape (da=${measured.daGas}, l2=${measured.l2Gas}) — the sponsored ` +
        `shape policy in claimFpcGasModel.ts is too tight or the model dropped a side effect`,
    )
  }
}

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
  return base
}

export function deriveClaimFpcGasBudgets(
  overheadGas: ClaimFpcMeasuredTx = meterClaimFpcOverheadGas(),
) {
  const base = verifiedOverheadGas(overheadGas)
  const batch = (...entries: ClaimFpcMeasuredTx[]) => entries.reduce(gasAdd, base)

  assertModelExact(
    "authorize_intents",
    privateSideEffectGas(authorizeIntentsEffects()),
    gasSub(measuredTx("sponsor[authorize_intents]"), base, "authorize_intents"),
  )
  assertModelExact(
    "registration gate",
    privateSideEffectGas(mergeEffects(authorizeIntentsEffects(), registrationGateEffects())),
    gasSub(measuredTx("subscribe[registration,authorize_intents]"), base, "registration gate"),
  )
  assertModelExact(
    "gift_voucher",
    privateSideEffectGas(giftVoucherEffects()),
    gasSub(measuredTx("sponsor[claim_fpc.gift_voucher]"), base, "gift_voucher"),
  )
  assertModelExact(
    "link_locator.announce",
    privateSideEffectGas(linkAnnounceEffects()),
    gasSub(measuredTx("sponsor[link_locator.announce]"), base, "link_locator.announce"),
  )
  const postRow = "subscribe[registration,noticeboard.post]"
  assertModelExact(
    "noticeboard.post",
    privateSideEffectGas(mergeEffects(noticeboardPostEffects(8), registrationGateEffects())),
    gasSub(measuredTx(postRow), base, "noticeboard.post"),
  )
  const bareOperation = measuredTx(`sponsor[${RELEASE}]`)
  assertModelExact(
    "registration + notify_sipa_recipient + broadcast_l1_operation_2k",
    firstDepositTxGas(operationAvmExecutionGas(bareOperation, 1), registrationGateEffects()),
    measuredTx(`subscribe[registration,oxide_token.notify_sipa_recipient,${RELEASE}]`),
  )
  const claimRow = "sponsor[authorize_intents,paylink_direct.claim,oxide_token.publish_da]"
  assertModelExact("paylink_direct.claim tx", paylinkClaimTxGas(base), measuredTx(claimRow))

  const mAuth = publicSideEffectGas(authorizeIntentsEffects())
  const mGift = worstGiftVoucherMarginal()
  const mSipaNotify = publicSideEffectGas(sipaNotifyEffects())
  const mLinkAnnounce = publicSideEffectGas(linkAnnounceEffects())
  const mNoticeboardPost = gasSub(measuredTx(postRow), base, "noticeboard.post")
  const pairOperation = measuredTx("sponsor[broadcaster.broadcast_l1_operation_pair_2k]")
  const operationDa = gasSub(pairOperation, bareOperation, "a second L1 operation").daGas
  const mL1Operation = operationBroadcastMarginal(bareOperation, 1, base, operationDa)
  const mL1Operation4k = operationBroadcastMarginal(
    measuredTx("sponsor[broadcaster.broadcast_l1_operation_4k]"),
    1,
    base,
    operationDa,
  )
  const mL1OperationPair = operationBroadcastMarginal(pairOperation, 2, base, operationDa)
  const mPublishDa = worstPublishDaMarginal()
  const mTransfer = worstTransferMarginal()
  const mWithdraw = worstWithdrawMarginal(MAX_WITHDRAWAL_RECOVERY_CHUNKS)
  const mPaylinkDeposit = worstPaylinkDepositMarginal()
  const mPaylinkClaim = worstPaylinkClaimMarginal()
  const mPaylinkClaimToL1 = worstPaylinkClaimToL1Marginal()
  const mPaylinkClaimWithWithdrawal = worstPaylinkClaimWithWithdrawalMarginal()
  const emailClaimRow = "sponsor[authorize_intents,paylink_email.claim,oxide_token.publish_da]"
  const mPaylinkEmailClaim = worstPaylinkEmailClaimMarginal(measuredTx(emailClaimRow), base)
  const mPaylinkEmailClaimToL1 = worstPaylinkEmailClaimToL1Marginal(measuredTx(emailClaimRow), base)

  const covers = (row: string, ...entries: ClaimFpcMeasuredTx[]) =>
    assertBudgetCovers(row, batch(...entries), measuredTx(row))
  covers(`sponsor[oxide_token.notify_sipa_recipient,${RELEASE}]`, mSipaNotify, mL1Operation)
  covers(
    "sponsor[authorize_intents,oxide_token.transfer,oxide_token.publish_da]",
    mAuth,
    mTransfer,
    mPublishDa,
  )
  covers(
    `sponsor[authorize_intents,oxide_token.withdraw,${RELEASE},oxide_token.publish_da]`,
    mAuth,
    mWithdraw,
    mL1Operation,
    mPublishDa,
  )
  covers(
    "sponsor[authorize_intents,paylink_direct.deposit,link_locator.announce,oxide_token.publish_da]",
    mAuth,
    mPaylinkDeposit,
    mLinkAnnounce,
    mPublishDa,
  )
  covers(claimRow, mAuth, mPaylinkClaim, mPublishDa)
  covers(emailClaimRow, mAuth, mPaylinkEmailClaim, mPublishDa)
  covers(
    `sponsor[paylink_direct.claim_to_l1,${RELEASE},oxide_token.publish_da]`,
    mPaylinkClaimToL1,
    mL1Operation,
    mPublishDa,
  )
  covers(
    `sponsor[paylink_direct.claim_with_withdrawal,${RELEASE},oxide_token.publish_da]`,
    mPaylinkClaimWithWithdrawal,
    mL1Operation,
    mPublishDa,
  )
  covers(
    `sponsor[paylink_email.claim_to_l1,${RELEASE},oxide_token.publish_da]`,
    mPaylinkEmailClaimToL1,
    mL1Operation,
    mPublishDa,
  )
  covers(
    `sponsor[authorize_intents,paylink_email.claim_to_l1,${RELEASE},oxide_token.publish_da]`,
    mAuth,
    mPaylinkEmailClaimToL1,
    mL1Operation,
    mPublishDa,
  )

  return {
    base,
    mAuth,
    mGift,
    mSipaNotify,
    mLinkAnnounce,
    mNoticeboardPost,
    mL1Operation,
    mL1Operation4k,
    mL1OperationPair,
    mPublishDa,
    mTransfer,
    mWithdraw,
    mPaylinkDeposit,
    mPaylinkClaim,
    mPaylinkClaimToL1,
    mPaylinkClaimWithWithdrawal,
    mPaylinkEmailClaim,
    mPaylinkEmailClaimToL1,
  }
}
