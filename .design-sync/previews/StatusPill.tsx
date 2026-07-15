import { StatusPill } from "@obsidion/web-ds"

export const Successful = () => <StatusPill label="Successful" icon="check-circle" iconColor="#56E79D" />

export const Unclaimed = () => <StatusPill label="Unclaimed" icon="clock" iconColor="#EED04E" />

export const YouOwe = () => (
  <StatusPill label="You owe" icon="alert-circle" labelColor="#FE708B" iconColor="#FE708B" />
)

export const Unverified = () => <StatusPill label="Unverified" />
