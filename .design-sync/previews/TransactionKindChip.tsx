import { TransactionKindChip } from "@obsidion/web-ds"

export const Received = () => <TransactionKindChip kind="received" />

export const Sent = () => <TransactionKindChip kind="sent" />

export const Deposit = () => <TransactionKindChip kind="deposit" />

export const Withdrawal = () => <TransactionKindChip kind="withdraw" />

export const YouOwe = () => <TransactionKindChip kind="incomingRequest" />

export const OwesYou = () => <TransactionKindChip kind="outgoingRequest" />

export const PaylinkSend = () => <TransactionKindChip kind="outgoingLink" />
