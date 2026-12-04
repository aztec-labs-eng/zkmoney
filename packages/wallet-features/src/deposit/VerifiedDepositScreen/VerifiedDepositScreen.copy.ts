export default {
  limit: "Up to {limit} per deposit.",
  limitUntil: "Up to {limit} per deposit. This address takes deposits until {date}.",
  /** Why the address is not here yet, by how far the Task has got. */
  waiting: {
    none: "Your verified address is being set up. This can take a few minutes.",
    authorizing: "Your verified address is being authorized. This can take a few minutes.",
    publishing: "Your verified address is being published. This can take a few minutes.",
  },
} as const
