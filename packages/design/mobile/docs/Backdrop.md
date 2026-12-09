---
category: Backgrounds
---

The page's grain under the Film and Fine backgrounds that the app's Settings offer beside the flat
page. It tiles a 128-point square from its container's top left across a screen's size, at the
phone's own scale. A page draws it behind its content, from the screen's top left, so the grain
stays still as the page scrolls over it and lines up under `TopBar`'s fill, which draws it too. On
the flat background it draws nothing.

The palette under each background takes the grain's average as its page and sheet color, with tiles
and controls tuned to it: a sheet is flat, at that average. `setBackground` sets the background on
screen for every component, and `useBackground` reads it. `background` draws another one, as these
stories do.

Film's grain sits on a 1-point grid and Fine's on single device pixels. In dark mode the brightest
grain keeps the action gradient at 3:1 or more; in light mode the darkest keeps secondary text at
4.5:1 or more. VoiceOver skips it.
