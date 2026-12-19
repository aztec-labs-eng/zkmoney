import {
  PageHeader,
  SectionHeader,
  MenuList,
  MenuListRow,
  PrimaryGradientButton,
  TextField,
} from "@obsidion/web-ds"
import { codeCopy } from "@obsidion/wallet-features/errorCatalog"
import { parseCardAmount } from "@obsidion/wallet-features/card/cardIntent"
import { cardTransactions } from "@obsidion/wallet-features/card/cardHistory"
import { cardUI } from "@obsidion/wallet-features/card/card.copy"
import { fmt } from "../../../lib/fmt"
import { useState } from "react"
import { cardCopy, cardPanels } from "@obsidion/wallet-features/card/card.copy"
import { cardFunds, type CardSnapshot } from "@obsidion/wallet-features/card/cardView"
import { CardRecords } from "../CardRecords/CardRecords"
import type {
  CardApplications,
  CardDisputes,
  QueryState,
  CardHistorySnapshot,
} from "@obsidion/front-core"
import type { CardFlowState, CardPanel } from "@obsidion/wallet-features/card/cardFlowState"
import styles from "../CardScreen/CardScreen.module.css"

export interface CardWorkspaceProps {
  state: CardFlowState
  snapshot?: CardSnapshot
  history?: CardHistorySnapshot
  applications?: QueryState<CardApplications>
  disputes?: QueryState<CardDisputes>
  connected?: boolean
  refreshRecords?(): void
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
  const navigate = (panel: CardPanel) => {
    setFields({})
    open(panel)
  }
  const field = (name: string, label: string, type = "text") => (
    <TextField
      label={label}
      type={type}
      inputMode="decimal"
      disabled={state.panel !== "controls" || !enabled || state.phase !== "idle"}
      value={fields[name] ?? ""}
      onChange={(value) => setFields({ ...fields, [name]: value })}
    />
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
    <PrimaryGradientButton
      title={label}
      testId={kind === "lock" ? "card-lock" : "card-caps-submit"}
      isDisabled={!allowed || state.phase !== "idle"}
      onClick={() => submit(kind, { ...fields, cardId: selectedCard?.id ?? "" })}
    />
  )
  return (
    <>
      <PageHeader
        title={state.panel === "overview" ? cardCopy.title : cardPanels[state.panel]}
        back={
          state.panel === "overview"
            ? undefined
            : {
                label: cardCopy.backToCard,
                onClick: () => navigate("overview"),
              }
        }
      />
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
          {state.requestRef && (
            <PrimaryGradientButton
              title={cardUI.checkRequest}
              buttonStyle="plain"
              onClick={props.check}
            />
          )}
        </section>
      )}
      <section className={state.panel === "overview" ? styles.overview : styles.panel}>
        {state.panel === "overview" && (
          <>
            <div className={styles.hero}>
              <div className={styles.balance}>
                <span>{cardCopy.balance}</span>
                <div className={styles.figure}>
                  <strong>
                    {funds?.available === undefined
                      ? cardUI.unavailable
                      : units(funds.available, props.decimals)}
                  </strong>
                  {funds?.available !== undefined && <span>{props.symbol}</span>}
                </div>
                {!fresh && <p>{cardUI.valuesNeedAFreshCheckpoint}</p>}
                <dl className={styles.balances}>
                  <dt>{cardCopy.finalized}</dt>
                  <dd>{amount(funds?.cash)}</dd>
                  <dt>{cardCopy.arriving}</dt>
                  <dd>{amount(funds?.pendingCredits)}</dd>
                </dl>
              </div>
              <div className={styles.card} aria-hidden="true">
                <span>{cardUI.zkMoney}</span>
                <strong>{cardUI.card}</strong>
              </div>
              <div className={styles.primaryActions}>
                <PrimaryGradientButton
                  title={cardPanels.fund}
                  testId="card-add-funds"
                  leadingIcon="plus"
                  onClick={() => navigate("fund")}
                />
                <PrimaryGradientButton
                  title={cardPanels.withdraw}
                  testId="card-withdraw"
                  buttonStyle="plain"
                  leadingIcon="arrow-up"
                  onClick={() => navigate("withdraw")}
                />
              </div>
            </div>
            {!fresh && snapshot && <p>{cardCopy.staleValues}</p>}
            {snapshot?.cards.map((card) => (
              <div key={card.id}>
                <p>
                  {card.user_lock_desired
                    ? cardCopy.locked
                    : card.status === "active"
                    ? cardCopy.activeCard
                    : card.status === "closed"
                    ? cardCopy.closedCard
                    : cardCopy.cardStatusPending}
                  {card.provider_restriction !== "none" && cardUI.cardRestricted}
                </p>
                {card.user_lock_desired && card.provider_restriction !== "locked" && (
                  <p>{cardCopy.lockPending}</p>
                )}
              </div>
            ))}
            <MenuList ariaLabel={cardCopy.manageCard}>
              <MenuListRow
                icon="lock"
                title={cardPanels.controls}
                subtitle={cardCopy.controlsDetail}
                testId="card-open-controls"
                onClick={() => navigate("controls")}
              />
              <MenuListRow
                icon="history-line"
                title={cardCopy.applications}
                subtitle={cardCopy.applicationsDetail}
                testId="card-open-application"
                onClick={() => navigate("application")}
              />
              <MenuListRow
                icon="alert-circle"
                title={cardCopy.disputes}
                subtitle={cardCopy.reportsDetail}
                testId="card-open-dispute"
                onClick={() => navigate("dispute")}
              />
            </MenuList>
            <section className={styles.activity}>
              <SectionHeader title={cardCopy.activity} />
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
                    <time dateTime={transaction.createdAt}>
                      {transaction.createdAt.slice(0, 10)}
                    </time>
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
                            posting.amount_token === null
                              ? undefined
                              : BigInt(posting.amount_token),
                          ),
                        })}
                      </p>
                    ))}
                  </article>
                ))}
            </section>
            <section className={styles.activity}>
              <SectionHeader title={cardCopy.accountAccess} tone="muted" />
              <MenuList density="compact" ariaLabel={cardCopy.accountAccess}>
                <MenuListRow
                  icon="passkey"
                  title={cardPanels.recovery}
                  testId="card-open-recovery"
                  onClick={() => navigate("recovery")}
                />
                <MenuListRow
                  icon="refresh"
                  title={cardPanels.migration}
                  testId="card-open-migration"
                  onClick={() => navigate("migration")}
                />
              </MenuList>
            </section>
          </>
        )}
        {state.panel === "application" && (
          <>
            <CardRecords
              kind="application"
              records={props.applications}
              connected={props.connected ?? false}
              refresh={() => props.refreshRecords?.()}
            />
            <aside className={styles.notice}>
              <SectionHeader title={cardCopy.newApplication} as="h3" />
              <p role="status">{cardCopy.applicationUnavailable}</p>
              <PrimaryGradientButton title={cardUI.verifyIdentityAndApply} isDisabled />
            </aside>
          </>
        )}
        {state.panel === "fund" && (
          <>
            <p role="status">{cardCopy.fundingUnavailable}</p>
            <p>{cardUI.onlyAdmittedDepositsBecomeCardFunds}</p>
            {field("amount", cardUI.amount, "text")}
            <PrimaryGradientButton title={cardUI.verifyDepositEligibility} isDisabled />
            <p>{cardUI.aVerifiedCredentialAndTheDeployed}</p>
          </>
        )}
        {state.panel === "withdraw" && (
          <>
            {field("amount", cardUI.amount)}
            <p role="status">{cardCopy.withdrawalUnavailable}</p>
            <PrimaryGradientButton title={cardUI.requestWithdrawalApproval} isDisabled />
            <p>{cardUI.aCoSignatureApprovesTheExact}</p>
            <PrimaryGradientButton
              title={cardCopy.independent}
              buttonStyle="plain"
              onClick={() => navigate("independent")}
            />
          </>
        )}
        {state.panel === "independent" && (
          <>
            <p role="status">{cardCopy.independentUnavailable}</p>
            <p>{cardCopy.independentDetail}</p>
            {field("amount", cardUI.amountToWithdraw)}
            <PrimaryGradientButton title={cardUI.requestIndependentWithdrawal} isDisabled />
            <p>{cardUI.yourWalletRecoversTheCurrentWithdrawal}</p>
            <p>{cardUI.partialCollectionPreservesTheOriginalMaturity}</p>
          </>
        )}
        {state.panel === "controls" && (
          <>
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
            <section className={styles.caps} data-testid="card-caps-effective">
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
            <section className={styles.caps} data-testid="card-caps-confirmed">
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
              <section className={styles.caps} data-testid="card-caps-requested">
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
            <div className={styles.form}>
              {field("perTransaction", cardUI.perPurchaseCap)}
              {field("perDay", cardUI.dailyCap)}
              {action("caps", cardUI.updateSpendingCaps, enabled && capsValid)}
              <p>{cardUI.capDecreasesApplyToNewRequests}</p>
            </div>
          </>
        )}
        {state.panel === "dispute" && (
          <>
            <CardRecords
              kind="dispute"
              records={props.disputes}
              connected={props.connected ?? false}
              refresh={() => props.refreshRecords?.()}
            />
            <aside className={styles.notice}>
              <SectionHeader title={cardCopy.newReport} as="h3" />
              <p role="status">{cardCopy.disputeUnavailable}</p>
              <PrimaryGradientButton title={cardUI.submitReport} isDisabled />
              <p>{cardUI.aSubmittedCaseDoesNotCreate}</p>
            </aside>
          </>
        )}
        {state.panel === "recovery" && (
          <>
            <p role="status">{cardCopy.recoveryUnavailable}</p>
            <p>{cardUI.recoverTheVerifiedMasterSecretThrough}</p>
            <ol>
              <li>{cardUI.confirmTheAccountTransition}</li>
              <li>{cardUI.confirmEachVaultControllerChange}</li>
              <li>{cardUI.confirmGatewayAuthenticationRotation}</li>
            </ol>
            <p>{cardUI.vaultKeysAndAddressesStayUnchanged}</p>
            <PrimaryGradientButton title={cardUI.continueAccountRecovery} isDisabled />
          </>
        )}
        {state.panel === "migration" && (
          <>
            <p role="status">{cardCopy.migrationUnavailable}</p>
            <p>{cardUI.chooseASupportedExitOrMigration}</p>
            <PrimaryGradientButton title={cardUI.recoverFrozenFunds} isDisabled />
          </>
        )}
      </section>
    </>
  )
}
