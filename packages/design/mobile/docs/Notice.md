---
category: Status & Feedback
---
A tile that says what happened or what still runs, NoticeRow's tile grown to a disc, a title, a line under it, and the actions it offers: "No wallet for this passkey" with "Try again" under it. The disc holds an icon on the control fill, in the `warn` color for a wait such as a network that does not answer and in `bad` for a failure. `busy` puts a spinner in the disc's place while what it says runs, and `aside` puts a few words at the title's end, such as how long a wait has run.

A notice with no body centers its title on the disc, so a title alone, such as "Syncing your wallet" on Wallet, has as much space under it as over it. In the regular tile, a title taller than the disc keeps the disc at its top, as a title with a body does. The compact tile centers its disc on its words either way.

`compact` makes a slimmer tile, with a smaller disc and words in the label and caption styles, for a notice over a page's own content, such as a payment's on Wallet. `sweep` runs a light in the brand gradient along the tile's foot while what it says runs. With Reduce Motion on, the light does not show.

NoticeRow stays the one-line strip with one action, and NoteLine a line with no tile.
