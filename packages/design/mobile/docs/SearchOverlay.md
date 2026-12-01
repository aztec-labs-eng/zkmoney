---
category: Navigation
---
The search over the whole screen, tab bar included, with its field focused and the keyboard up. On iOS the app stays in view under it, blurred by the system's material, and the field and the round close button beside it are Liquid Glass from iOS 26. On Android it is Material 3's full-screen search: the page's own surface, a back button at the field's start, and a hairline under the field. As it opens there, it sets the status bar's icons for the app's theme, since Android gives its window light icons whatever the page shows. `clear` puts a cross at the field's end while it holds text. `close` is the round button on iOS and the back button on Android, and the system's back gesture and the screen reader's escape gesture press it too. `onSubmit` runs on the keyboard's Search key.

The blur and what the search found fade in as the field drops into place, and fade out as `open` turns false, at once when the phone asks for less motion. While it fades out it takes no touches. Where the field and the close button are Liquid Glass, they move without fading, since UIKit draws no glass under a faded parent. `children` are what the search found, laid out at the page's sides under the field: a ScrollView that clears the keyboard. The overlay holds no search logic: the screen owns the query and the results.

`onClosed` runs once it has left the screen, after iOS has dismissed it. Open what a result leads to there: a sheet iOS presents while the search is still up goes when the search goes.
