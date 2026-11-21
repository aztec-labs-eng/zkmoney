---
category: Status & Feedback
---
A vertical checklist of what runs, the web's `StepTracker` without its caption: the wallet starting, the passkey, finding the account. Each step is `done` (a tick on the good color), `now` (a spinner), `next` (an empty circle, its label grayed) or `warn` (a circle and its line in the warn color, for a step the network holds up). More than one step can be `now` at once, such as the wallet starting while the passkey is asked. `aside` puts a few words at a step's end, such as how long it has run, and `detail` a line under it.

Each circle grows in when its step changes state, and a row grows or loses its line with the layout's own animation. Give each step an `id` that stays the same while its words change, as "Starting zk.money" becomes "zk.money started". Put the list on a `Card` with 20 points of padding.
