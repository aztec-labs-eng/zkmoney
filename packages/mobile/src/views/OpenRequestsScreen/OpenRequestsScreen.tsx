import type { ActivityEntry, ActivityItem, ReceivedRequest } from "@obsidion/mobile-engine/protocol"
import copy from "@obsidion/wallet-features/activity/RequestsScreen/RequestsScreen.copy"
import rowCopy from "@obsidion/wallet-features/activityRow.copy"
import remindCopy from "@obsidion/wallet-features/contacts/remind.copy"
import { StyleSheet, View } from "react-native"
import {
  ActivityRow,
  ActivityRowSkeleton,
  Callout,
  EmptyState,
  GroupLabel,
  RowGroup,
  ScreenHeader,
  space,
  Text,
  TextButton,
  type ActivityRowAction,
} from "@obsidion/mobile-ds"
import { openItems, openRequestLink, rowView } from "../../logic/activity/activity"
import { nonContactAsks, requestLine, requestParty } from "../../logic/contacts/contacts"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { splitWords } from "../../logic/failure/failure"
import { ActivityItemRow } from "../ActivityItemRow/ActivityItemRow"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { NonContactRequestsEntry } from "../NonContactRequests/NonContactRequests"
import type { PaidRequest } from "../PaySheet/PaySheet"
import { shareOwn } from "../RequestLinkSheet/RequestLinkSheet"
import type { OpenedRequest } from "../RequestSheet/RequestSheet"
import { RequestsUnavailable } from "../RequestsUnavailable/RequestsUnavailable"
import { copy as own } from "./OpenRequestsScreen.copy"
import { useAnswers, type Answers } from "./useAnswers"

interface Props {
  engine: EngineClient
  account: WalletAccount
  onNew(): void
  /** Opens a request link's detail, or a split's page. */
  onOpen(item: ActivityItem): void
  /** Opens the sheet of a request to or from a contact. */
  onOpenRequest(request: OpenedRequest): void
  onPay(tag: string, request: PaidRequest): void
  /** Opens the requests from people outside the contacts. */
  onNonContacts(): void
  onBack(): void
}

/**
 * The unpaid requests in two groups, as the web's Requests page: Received holds those the contacts
 * sent the account, with the ones from people outside them behind their own entry, and Sent the ones
 * the account made. A split's unpaid shares are one row, which opens the split.
 */
export function OpenRequestsScreen(props: Props) {
  const { engine, account, onNew, onNonContacts, onBack } = props
  const answers = useAnswers(engine)
  const { activity } = account
  const received = activity?.received
  const sent = openItems(activity, "requests")
  const others = nonContactAsks(account.chats).length > 0
  const now = Date.now()
  const row = { ...props, answers, now }
  const { problem } = answers
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={own.back} onBack={onBack}>
        <TextButton label={copy.newRequest} icon="plus-line" onPress={onNew} />
      </ScreenHeader>
      {problem &&
        (problem.failure ? (
          <FailureMessage
            failure={problem.failure}
            reports={engine.reports}
            words={problem.words}
          />
        ) : (
          <Callout tone="bad" {...splitWords(problem.words)} announce />
        ))}
      {!activity?.complete ? (
        <RowGroup>
          <ActivityRowSkeleton rows={3} />
        </RowGroup>
      ) : received?.length === 0 && !others && sent.length === 0 ? (
        <EmptyState icon="arrows-down-up" title={copy.emptyTitle} body={copy.emptyBody} />
      ) : (
        <>
          <View style={styles.group}>
            <GroupLabel count={received?.length}>{copy.received}</GroupLabel>
            {activity.requestsUnavailable ? (
              <RequestsUnavailable />
            ) : !received ? (
              <RowGroup>
                <ActivityRowSkeleton rows={1} />
              </RowGroup>
            ) : received.length > 0 || others ? (
              <RowGroup>
                {received.map((request) => (
                  <ReceivedRow key={request.id} request={request} {...row} />
                ))}
                {others && (
                  <View style={styles.entry}>
                    <NonContactRequestsEntry
                      account={account}
                      title={copy.notInContacts}
                      onPress={onNonContacts}
                    />
                  </View>
                )}
              </RowGroup>
            ) : (
              <None>{copy.emptyReceived}</None>
            )}
          </View>
          <View style={styles.group}>
            <GroupLabel count={sent.length}>{copy.sent}</GroupLabel>
            {sent.length > 0 ? (
              <RowGroup>
                {sent.map((item) => (
                  <SentRow key={item.id} item={item} {...row} />
                ))}
              </RowGroup>
            ) : (
              <None>{copy.emptySent}</None>
            )}
          </View>
        </>
      )}
    </>
  )
}

type RowProps = Props & { answers: Answers; now: number }

/** A request a contact sent: Decline and Pay, and a press opens its sheet. */
function ReceivedRow({
  request: { id, tag, ts, row },
  account: { chats, contacts },
  answers,
  now,
  onOpenRequest,
  onPay,
}: RowProps & { request: ReceivedRequest }) {
  // Its bubble in their chat carries what paying it takes.
  const request = requestLine(chats, tag, id)?.request
  const party = requestParty(contacts, { tag })
  return (
    <ActivityRow
      {...rowView({ ts }, row, now, true)}
      actions={[
        {
          title: rowCopy.action.decline,
          disabled: answers.busy,
          onPress: () => answers.decline(id),
        },
        {
          title: rowCopy.action.pay,
          tone: "gradient",
          disabled: answers.busy || !request || !party.canPay,
          onPress: () => request && onPay(tag, request),
        },
      ]}
      onPress={() => onOpenRequest({ id, ...party })}
    />
  )
}

/**
 * A request the account made: Cancel request, then Remind for one to a contact and Share for a link.
 * A split's row has no buttons: its page has them.
 */
function SentRow({
  item,
  account: { chats, contacts, tag: ownTag = "" },
  answers,
  now,
  onOpen,
  onOpenRequest,
}: RowProps & { item: ActivityEntry }) {
  const { id } = item
  const tag = item.kind === "request" ? item.counterparty?.tag : undefined
  const asked = tag ? requestLine(chats, tag, id)?.request : undefined
  const cancel = (onPress: () => void): ActivityRowAction => ({
    title: rowCopy.action.cancelRequest,
    disabled: answers.busy,
    onPress,
  })
  const url = item.kind === "request" ? item.url : undefined
  const actions: ActivityRowAction[] = tag
    ? [
        cancel(() => answers.cancel(id)),
        {
          title: asked?.reminded ? remindCopy.sent : remindCopy.idle,
          tone: "gradient",
          disabled: answers.busy || !asked || asked.reminded,
          onPress: () => answers.remind(id),
        },
      ]
    : [
        ...(openRequestLink(item) ? [cancel(() => answers.cancelLink(id))] : []),
        ...(url
          ? [
              {
                title: rowCopy.action.share,
                tone: "gradient" as const,
                onPress: () => void shareOwn(url, ownTag),
              },
            ]
          : []),
      ]
  return (
    <ActivityItemRow
      item={item}
      now={now}
      dated
      actions={actions}
      onOpen={
        tag && asked ? () => onOpenRequest({ id, ...requestParty(contacts, { tag }) }) : onOpen
      }
    />
  )
}

/** What a group with no rows says in their place. */
const None = ({ children }: { children: string }) => (
  <Text variant="caption" tone="secondary" align="center" style={styles.none}>
    {children}
  </Text>
)

const styles = StyleSheet.create({
  group: { gap: space[8] },
  entry: { paddingHorizontal: space[8] },
  none: { paddingVertical: space[16] },
})
