import { codeCopy } from "@obsidion/wallet-features/errorCatalog"
import { parseCardAmount } from "@obsidion/wallet-features/card/cardIntent"
import { cardTransactions } from "@obsidion/wallet-features/card/cardHistory"
import { cardUI } from "@obsidion/wallet-features/card/card.copy"
import { fmt } from "../../../lib/fmt"
import { useState } from "react"
import { cardCopy, cardPanels, cardDisputeReasons } from "@obsidion/wallet-features/card/card.copy"
import { cardFunds, type CardSnapshot } from "@obsidion/wallet-features/card/cardView"
import type { CardHistorySnapshot } from "@obsidion/front-core"
import type { CardFlowState, CardPanel } from "@obsidion/wallet-features/card/cardFlowState"
import styles from "../CardScreen/CardScreen.module.css"

export interface CardWorkspaceProps {
  state: CardFlowState
  snapshot?: CardSnapshot
  history?: CardHistorySnapshot
  fresh: boolean
  decimals: number
  symbol: string
  enabled: boolean
  open(panel: CardPanel): void
  submit(action: "lock" | "caps", fields: Record<string, string>): void
  check(): void
}
const units = (value: bigint, decimals: number) => {
  const text = value.toString().padStart(decimals + 1, "0")
  return decimals === 0 ? text : `${text.slice(0, -decimals)}.${text.slice(-decimals)}`
}

/** Views receive feature commands and loaded facts. They never reach the gateway or chain. */
export function CardWorkspace(props: CardWorkspaceProps) {
  const { state, snapshot, fresh, enabled, open, submit } = props
  const [fields, setFields] = useState<Record<string, string>>({})
  const field = (name: string, label: string, type = "text") => (
    <label className={styles.field}>
      {label}
      <input
        type={type}
        disabled={state.panel !== "controls"}
        value={fields[name] ?? ""}
        onChange={(e) => setFields({ ...fields, [name]: e.target.value })}
      />
    </label>
  )
  const cards =
    snapshot?.cards.filter(
      (card) => card.status !== "closed" && card.provider_restriction !== "closed",
    ) ?? []
  const selectedCard = cards.find((card) => card.id === fields.cardId) ?? cards[0]
  const capsValid =
    parseCardAmount(fields.perTransaction ?? "", props.decimals) !== undefined &&
    parseCardAmount(fields.perDay ?? "", props.decimals) !== undefined
  const vault = snapshot?.vaults[0]
  const funds = vault && cardFunds(vault, fresh)
  const amount = (value: bigint | undefined) =>
    value === undefined ? cardUI.unavailable : `${units(value, props.decimals)} ${props.symbol}`
  const action = (
    kind: Parameters<CardWorkspaceProps["submit"]>[0],
    label: string,
    allowed = enabled,
  ) => (
    <button
      disabled={!allowed || state.phase !== "idle"}
      onClick={() => submit(kind, { ...fields, cardId: selectedCard?.id ?? "" })}
    >
      {label}
    </button>
  )
  return (
    <>
      <nav className={styles.tabs} aria-label={cardUI.cardActions}>
        {Object.entries(cardPanels).map(([panel, title]) => (
          <button
            key={panel}
            aria-current={state.panel === panel ? "page" : undefined}
            onClick={() => {
              setFields({})
              open(panel as CardPanel)
            }}
          >
            {title}
          </button>
        ))}
      </nav>
      {state.failure && (
        <p role="alert" data-error-code={state.failure.code}>
          {codeCopy(state.failure)}
        </p>
      )}
      {state.phase !== "idle" && (
        <section className={styles.recovery} role="status">
          <h2>
            {state.phase === "unknown"
              ? cardCopy.unknown
              : state.phase === "completed"
              ? cardUI.requestCompleted
              : state.phase === "refused"
              ? cardUI.requestUnavailable
              : cardCopy.pending}
          </h2>
          <p>
            {state.phase === "unknown"
              ? cardCopy.unknownDetail
              : cardUI.theOperationStatusIsSeparateFrom}
          </p>
          {state.requestRef && <button onClick={props.check}>{cardUI.checkRequest}</button>}
        </section>
      )}
      <section className={styles.panel}>
        {state.panel === "overview" && (
          <>
            <div className={styles.balance}>
              <span>{cardCopy.balance}</span>
              <strong>{amount(funds?.available)}</strong>
              {!fresh && <p>{cardUI.valuesNeedAFreshCheckpoint}</p>}
            </div>
            <div className={styles.card} aria-hidden="true">
              <span>{cardUI.zkMoney}</span>
              <strong>{cardUI.card}</strong>
            </div>
            <div className={styles.tabs}>
              <button onClick={() => open("fund")}>{cardPanels.fund}</button>
              <button onClick={() => open("withdraw")}>{cardPanels.withdraw}</button>
            </div>
            <dl>
              <dt>{cardCopy.finalized}</dt>
              <dd>{amount(funds?.cash)}</dd>
              <dt>{cardCopy.arriving}</dt>
              <dd>{amount(funds?.pendingCredits)}</dd>
            </dl>
            {!fresh && snapshot && <p>{cardCopy.staleValues}</p>}
            {snapshot?.cards.map((card) => (
              <div key={card.id}>
                <p>
                  {card.user_lock_desired ? cardCopy.locked : card.status}
                  {card.provider_restriction !== "none" && cardUI.cardRestricted}
                </p>
                {card.user_lock_desired && card.provider_restriction !== "locked" && (
                  <p>{cardCopy.lockPending}</p>
                )}
              </div>
            ))}
            <h2>{cardCopy.activity}</h2>
            {props.history && props.history.transactions.length === 0 && (
              <p>{cardCopy.noActivity}</p>
            )}
            {!props.history && <p>{cardUI.activityUnavailable}</p>}
            {props.history &&
              cardTransactions(props.history).map((transaction) => (
                <article className={styles.posting} key={transaction.id}>
                  <strong>
                    {transaction.kind === "declined"
                      ? cardUI.declinedPurchase
                      : transaction.kind === "credit"
                      ? cardUI.refundOrCredit
                      : transaction.kind === "approved"
                      ? cardUI.cardPurchase
                      : cardUI.activityRecorded}
                  </strong>
                  <time dateTime={transaction.createdAt}>{transaction.createdAt.slice(0, 10)}</time>
                  {transaction.postingPending && <p>{cardUI.purchaseRecordedPostingPending}</p>}
                  {transaction.postings.map((posting) => (
                    <p key={posting.posting_id}>
                      {posting.direction === "credit" && <span>{cardUI.refundOrCredit} · </span>}
                      {fmt(cardUI.finalizedPosting, {
                        paid: amount(
                          posting.finalized_paid === null
                            ? undefined
                            : BigInt(posting.finalized_paid),
                        ),
                        amount: amount(
                          posting.amount_token === null ? undefined : BigInt(posting.amount_token),
                        ),
                      })}
                    </p>
                  ))}
                </article>
              ))}
          </>
        )}
        {state.panel === "application" && (
          <>
            <h2>{cardUI.getACard}</h2>
            <p role="status">{cardCopy.applicationUnavailable}</p>
            <button disabled>{cardUI.verifyIdentityAndApply}</button>
          </>
        )}
        {state.panel === "fund" && (
          <>
            <h2>{cardUI.addFunds}</h2>
            <p role="status">{cardCopy.fundingUnavailable}</p>
            <p>{cardUI.onlyAdmittedDepositsBecomeCardFunds}</p>
            {field("amount", cardUI.amount, "text")}
            <button disabled>{cardUI.verifyDepositEligibility}</button>
            <p>{cardUI.aVerifiedCredentialAndTheDeployed}</p>
          </>
        )}
        {state.panel === "withdraw" && (
          <>
            <h2>{cardUI.withdrawFunds}</h2>
            {field("amount", cardUI.amount)}
            <p role="status">{cardCopy.withdrawalUnavailable}</p>
            <button disabled>{cardUI.requestWithdrawalApproval}</button>
            <p>{cardUI.aCoSignatureApprovesTheExact}</p>
            <button onClick={() => open("independent")}>{cardCopy.independent}</button>
          </>
        )}
        {state.panel === "independent" && (
          <>
            <h2>{cardCopy.independent}</h2>
            <p role="status">{cardCopy.independentUnavailable}</p>
            <p>{cardCopy.independentDetail}</p>
            {field("amount", cardUI.amountToWithdraw)}
            <button disabled>{cardUI.requestIndependentWithdrawal}</button>
            <p>{cardUI.yourWalletRecoversTheCurrentWithdrawal}</p>
            <p>{cardUI.partialCollectionPreservesTheOriginalMaturity}</p>
          </>
        )}
        {state.panel === "controls" && (
          <>
            <h2>{cardUI.cardControls}</h2>
            {!fresh && snapshot && <p>{cardCopy.staleValues}</p>}
            <p>{cardUI.aLockBlocksNewApprovalsLocally}</p>
            {cards.length > 1 && (
              <select
                aria-label={cardUI.card}
                value={selectedCard?.id ?? ""}
                onChange={(event) => setFields({ ...fields, cardId: event.target.value })}
              >
                {cards.map((card) => (
                  <option key={card.id} value={card.id}>
                    {card.id}
                  </option>
                ))}
              </select>
            )}
            {action(
              "lock",
              selectedCard?.user_lock_desired ? cardUI.unlockCard : cardUI.lockCard,
              enabled && selectedCard !== undefined,
            )}
            <section data-testid="card-caps-effective">
              <h3>{cardCopy.localCaps}</h3>
              <dl>
                <dt>{cardCopy.capPurchase}</dt>
                <dd>
                  {amount(
                    snapshot?.capsEffective
                      ? BigInt(snapshot.capsEffective.perTransaction)
                      : undefined,
                  )}
                </dd>
                <dt>{cardCopy.capDay}</dt>
                <dd>
                  {amount(
                    snapshot?.capsEffective ? BigInt(snapshot.capsEffective.perDay) : undefined,
                  )}
                </dd>
              </dl>
            </section>
            <section data-testid="card-caps-confirmed">
              <h3>{cardCopy.confirmedCaps}</h3>
              <dl>
                <dt>{cardCopy.capPurchase}</dt>
                <dd>
                  {amount(
                    snapshot?.capsConfirmed
                      ? BigInt(snapshot.capsConfirmed.perTransaction)
                      : undefined,
                  )}
                </dd>
                <dt>{cardCopy.capDay}</dt>
                <dd>
                  {amount(
                    snapshot?.capsConfirmed ? BigInt(snapshot.capsConfirmed.perDay) : undefined,
                  )}
                </dd>
              </dl>
            </section>
            {snapshot?.caps && (
              <section data-testid="card-caps-requested">
                <h3>{cardCopy.requestedCaps}</h3>
                <p>{snapshot.caps.processorStatus}</p>
                <dl>
                  <dt>{cardCopy.capPurchase}</dt>
                  <dd>{amount(BigInt(snapshot.caps.perTransaction))}</dd>
                  <dt>{cardCopy.capDay}</dt>
                  <dd>{amount(BigInt(snapshot.caps.perDay))}</dd>
                </dl>
              </section>
            )}
            {field("perTransaction", cardUI.perPurchaseCap)}
            {field("perDay", cardUI.dailyCap)}
            {action("caps", cardUI.updateSpendingCaps, enabled && capsValid)}
            <p>{cardUI.capDecreasesApplyToNewRequests}</p>
          </>
        )}
        {state.panel === "dispute" && (
          <>
            <h2>{cardUI.reportAProblem}</h2>
            <p role="status">{cardCopy.disputeUnavailable}</p>
            {field("transactionId", cardUI.transaction)}
            <label className={styles.field}>
              {cardUI.reasonCode}
              <select
                disabled
                value={fields.reasonCode ?? "unauthorized"}
                onChange={(event) => setFields({ ...fields, reasonCode: event.target.value })}
              >
                {Object.entries(cardDisputeReasons).map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {field("description", cardUI.describeTheProblem)}
            <button disabled>{cardUI.submitReport}</button>
            <p>{cardUI.aSubmittedCaseDoesNotCreate}</p>
          </>
        )}
        {state.panel === "recovery" && (
          <>
            <h2>{cardUI.recoverYourAccount}</h2>
            <p role="status">{cardCopy.recoveryUnavailable}</p>
            <p>{cardUI.recoverTheVerifiedMasterSecretThrough}</p>
            <ol>
              <li>{cardUI.confirmTheAccountTransition}</li>
              <li>{cardUI.confirmEachVaultControllerChange}</li>
              <li>{cardUI.confirmGatewayAuthenticationRotation}</li>
            </ol>
            <p>{cardUI.vaultKeysAndAddressesStayUnchanged}</p>
            <button disabled>{cardUI.continueAccountRecovery}</button>
          </>
        )}
        {state.panel === "migration" && (
          <>
            <h2>{cardUI.networkMigration}</h2>
            <p role="status">{cardCopy.migrationUnavailable}</p>
            <p>{cardUI.chooseASupportedExitOrMigration}</p>
            <button disabled>{cardUI.recoverFrozenFunds}</button>
          </>
        )}
      </section>
    </>
  )
}
