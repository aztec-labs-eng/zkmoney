---
category: Backgrounds
---

The page's grain, Film, which every page of the app draws. It tiles a 128-point square from its
container's top left across a screen's size, at the phone's own scale. A page draws it behind its
content, from the screen's top left, so the grain stays still as the page scrolls over it and lines
up under `TopBar`'s fill, which draws it too.

The palette takes the grain's average as its page and sheet color, with tiles and controls tuned to
it: a sheet is flat, at that average.

The grain sits on a 1-point grid. In dark mode its brightest grain keeps the action gradient at 3:1
or more; in light mode its darkest keeps secondary text at 4.5:1 or more. VoiceOver skips it.
