---
category: Sheets & Modals
---
A card centered over the dimmed screen, for an outcome the user must see before going on, as the redesign's "We found your account". It holds a title in the page style, then what it says and the actions it offers. `busy` puts a spinner before the title while what it says runs, and `aside` puts a few words at the title's end, such as how long a wait has run. With `onClose`, a close button sits at the title's end, and Android's back and VoiceOver's escape close it too. Without one, only the page takes it down, as while a wait runs. VoiceOver and TalkBack read out its title each time it changes. It keeps clear of the status bar and the home indicator, and scrolls when what it says is taller than the space between them.

It scales in from 96% and fades in with the dimmed screen under it, without the scale when the phone asks for less motion. It is drawn in the page, not by the system, so render it last in a screen that fills the window, and keep it mounted while what it says changes, so it appears once. Use `Sheet` for a task the user works through, and a dialog for news that needs no more than a choice.
