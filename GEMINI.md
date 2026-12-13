# Project Rules: Импостър: Българско издание

## Architecture & File Separation
- Never put CSS or JavaScript inline inside `index.html`.
- Keep strict separation of concerns:
  - `index.html`: Semantic HTML5 structure and screen containers only.
  - `css/styles.css`: All styling, CSS custom properties, layout rules, and keyframe animations.
  - `js/engine.js`: Pure game state machine (role assignment, random starter selection, anti-repeat pool, vote tallying, scoring). No DOM manipulation inside `engine.js`.
  - `js/ui.js`: DOM rendering, press-and-hold card reveal gesture, Web Audio timer chimes, and URL hash deck encoding/decoding.
  - `data/words-bg.json`: Categorized Bulgarian dictionary where every entry is `{ "word": "...", "hint": "..." }`.

## Language & Localization
- Every visible UI label, button, tooltip, modal, and dictionary entry must be in natural, idiomatic Bulgarian (Cyrillic).
- Use Google Fonts with full Cyrillic support (`Oswald` or `Sofia Sans Extra Condensed` for display titles, `Manrope` or `Inter` for clean UI legibility).

## Visual Direction (No Generic AI Tropes)
- Aesthetic: Tactile tabletop party card game — high-contrast dark slate (`#0F1115`), warm parchment/bone card surfaces (`#F4F1EA`), signal crimson (`#E63946`) for Imposter alerts, and emerald (`#2A9D8F`) for Civilians.
- Strictly forbid purple/indigo gradients, generic SaaS hero sections, heavy drop-shadow clutter, or decorative stock icons.
- Mobile-first pass-and-play ergonomics: minimum `48px` touch targets, `100dvh` viewport lock without awkward scrolling during card reveals, and physical card-flip/press-and-hold interactions.