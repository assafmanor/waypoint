# The remaining assistant screens

**Date:** 2026-12-31. Mockup only, no app code. Decisions are in [ADR-0245](../decisions/0245-people-bring-their-own-assistant.md), "The screens"; the drawing is [`an-assistant-is-seen-and-switched-off-v1.html`](../../mockups/an-assistant-is-seen-and-switched-off-v1.html).

**Asked of the owner, who picked the symbol:** the label on a row as a symbol or as words. The first drawing of ADR-0245 put "דנה, דרך Claude" on the row, and ADR-0174 §8 took names off rows. Measured at 360px, the symbol adds 13px to a row with no other marks and the words add 15px, so height does not decide it. Repetition does: a trip built with an assistant would show the same sentence on every row.

**Later the same day, two notes from the owner.** They did not recognise "my account" in §1: the drawing showed one section and called it the screen. A frame that changes part of an existing screen has to show the whole screen, marked. And they asked whether changes and approvals belong on a page of their own instead of Home. Both are redrawn in [`assistant-updates-get-a-page-v1.html`](../../mockups/assistant-updates-get-a-page-v1.html), with real DOM captured from the app.

**Then three more notes.** Hiding faces to fit the bell was refused, and three layouts that hid nothing were still "crowded", so the drawing now removes instead of rearranging: one circle for the group, Share inside its sheet, the bell alone on the right. A bottom tab is drawn as the place outside the header. The page widened to changes made by hand, which made volume the problem: §3 is the owner's own examples (20 edits to one booking, 20 bookings, 100 changes), each as one line.
