import { StatusBadge } from "@obsidion/web-ds"

export const Pending = () => <StatusBadge label="Pending" badgeStyle="pending" />

export const Unclaimed = () => <StatusBadge label="Unclaimed" badgeStyle="awaitingClaim" />

export const YouOwe = () => <StatusBadge label="You owe" badgeStyle="request" />

export const Failed = () => <StatusBadge label="Failed" badgeStyle="failed" />

export const Cancelled = () => <StatusBadge label="Cancelled" badgeStyle="cancelled" />

export const Replaced = () => <StatusBadge label="Replaced" badgeStyle="replaced" />
