---
category: Sheets & Modals
---
A modal sheet that rises from the foot of the screen over a dimmed page, the app's counterpart of the web wallet's `Modal` on a phone. It is the system's own sheet, Material's modal bottom sheet on Android and the SwiftUI sheet on iOS. It sizes itself to its content and rises above the keyboard while one shows. Put its main action in `footer`: the footer stays in view below the content, and when the keyboard leaves too little room for both, as on iPhone Duo's folded display, the content scrolls above it.

With `onClose`, the sheet shows a drag handle, and a swipe down, a tap on the dimmed page, Android's back gesture and VoiceOver's escape gesture close it. Without one, the user cannot leave it, as while a payment is being made. Start its content with a `SheetHead`. A system sheet cannot be drawn inside a story's frame, so its stories open it from a button.

Render the page's sheet inside `Sheet.Presence`. iOS must keep a sheet until it has slid away: one taken from under it stays on screen empty and leaves iOS unable to present another. So when the page takes its sheet down, or swaps it for another, `Sheet.Presence` keeps the old one until iOS has dismissed it, and the next one waits. For the same reason, a sheet with several steps, such as the pay sheet, keeps one `Sheet` and changes what it holds.
