---
category: Navigation
---
The top bar's search: a capsule with the search icon and the placeholder, which a tap opens into the search, such as `SearchOverlay`. It takes no typing of its own. From iOS 26 it is Liquid Glass and answers a touch; elsewhere it is a capsule on the tile fill that dims while pressed. `disabled` keeps its look, dimmed, and opens nothing, as Wallet's top bar does while a launch waits for the account to open.

`onPress` gets where the capsule sits in the window, which `SearchOverlay` takes as `from` to grow its field out of the capsule.

VoiceOver reads `label` as a search field.
