---
category: Status & Feedback
---
A tinted tile that says what went wrong, what waits, or what came of a request, with the next step on its buttons: "Request not delivered", "@leo didn't get it. Try again in a moment.", and Try again under it. It is the app's tile for an error that isn't about a field, and for a result that comes back in an error's place.

`tone` picks the tint. `bad` is red, for a failure. `warn` is amber, for a wait or something that can be tried again, such as a network that does not answer. On both, the glyph and the title take the tint's ink. `neutral` is the plain tile, for a result that isn't an error, such as a contact who can't receive requests yet: its glyph is grey and its title in the text color. The body is in the text color on every tone. Each tone has its glyph, and `icon` swaps it.

`actions` are the next steps, under the words and in line with the title, each on a capsule: a light one over a red or amber tint, and the control grey on a neutral tile. `children` go under the actions, such as the line that says a report was sent.

`onPress` makes the whole tile a button with a chevron at its end, for a tile that opens what it is about, such as a failed payment's tile on Wallet. Such a tile has no actions. `compact` makes a slimmer tile, for one over a page's own content. A tile with no body centers its title on the glyph.

VoiceOver reads the title and the body as one element, then each action. `announce` has VoiceOver read them as the tile appears, for a failure that shows after a tap while VoiceOver's focus stays on the button. Notice stays the tile for news and what still runs, with its disc and spinner.
