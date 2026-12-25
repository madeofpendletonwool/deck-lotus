# Barlow Condensed

The life counter's one display face, on the web (`/table`) and in the Android app.

- Family: **Barlow Condensed** by Jeremy Tribby, from google/fonts (`ofl/barlowcondensed`), version 1.408.
- License: SIL Open Font License 1.1, see `OFL.txt`.
- Files: `BarlowCondensed-Medium` (500, names and labels) and `BarlowCondensed-SemiBold` (600, life
  totals and counters), each as `.ttf` (Android `res/font`) and `.woff2` (web, converted from the
  same TTF with fontTools).
- Figures are proportional by default. Turn on tabular figures so totals don't jump as they change:
  `font-variant-numeric: tabular-nums` on the web, `fontFeatureSettings = "tnum"` on Android.
