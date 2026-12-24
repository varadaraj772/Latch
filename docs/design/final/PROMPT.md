Apply the designs in docs/design/final/ to all screens. Read every PNG; the HTML
files beside them have the exact colours and spacing. 2 hours maximum.

Visual and wording changes only, except pagination. Keep every existing feature,
state, warning and confirmation, even if a mockup does not show it. Mockup names,
counts and times are examples: show real data only.

- Typeface Nunito Sans (self-host it as the current font is). Rounded cards, pill
  buttons and inputs.
- Logo: a lock icon in a black circle, "Latch" in larger bold text, then a thin
  divider before the nav. Clicking it goes home. It must not look like a nav item.
- Nav: small icon beside each label, no underlines, only the current page has a
  filled black pill. Keep the icons in the phone menu.
- Status: a circular icon plus a short coloured word. No badges or status dots.
- Text, lists and buttons in a card line up with its title.
- Events and affected lists: replace "Show 50 more" with Newer/Older pages of 10,
  using the existing cursor. Keep filters and the return position. Test that
  nothing is skipped or repeated.
- Anything clickable (buttons, links, rows, nav, tabs, segmented controls,
  checkboxes, radios, dropdowns, expandable sections) shows a pointer cursor on
  hover and a visible hover and keyboard-focus state. Disabled controls do not.
- Phone layouts for every screen, no sideways scrolling. Only home has a phone
  mockup; follow its pattern.

Run pnpm check, commit, deploy, show live phone and laptop screenshots of each
screen, and stop.
