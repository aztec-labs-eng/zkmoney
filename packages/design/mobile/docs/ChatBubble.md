---
category: Rows & Lists
---
A transfer or a request in a contact's chat, the web's `ChatBubble`: the user's own on the right beside their avatar, the other person's on the left beside theirs. A pill names what it is (Sent, Received, Pending, Owes you, You owe, You paid, Declined) with the web's `icon`, the amount sits under it, then the note and the time.

`tone` colors the pill: `plain` for a transfer, `request` (gold) for an open request, `settled` (green) for one the user paid, and `error` (red) for a failed transfer or a declined request. `struck` strikes the amount through, as on a declined request or a failed or cancelled transfer. `tick` marks the time: `proving` with a spinner while the proof runs, `sent` with one muted tick once the node has it, `mined` with green ticks (two on the user's side), and `none` with nothing.

With `onPress` the whole bubble is a button that opens the transfer's detail sheet or an open request's sheet, where the request is answered, so the bubble holds no buttons. A bubble without `onPress` opens nothing.
