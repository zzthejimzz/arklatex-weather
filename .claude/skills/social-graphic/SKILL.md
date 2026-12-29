---
name: social-graphic
description: Make an Instagram/Facebook/Snapchat graphic (plus caption) for a severe-weather day in the ArkLaTex, in the broadcast's own look — real SPC outlook map, outlook card, per-city storm timing. Use when Jim asks for a social post, graphic, IG/Snap image, or an updated one after a forecast change.
---

# Social graphic for weather-active days

`scripts/social.js` renders `social.html`: the broadcast's basemap, SPC
categorical outlook, outlook card and fonts in a portrait frame, plus a
per-city timing strip from the NWS hourly forecasts. It starts its own Vite
server; nothing else needs to run.

- **feed** — 1080×1350 (4:5): Instagram/Facebook feed, X.
- **story** — 1080×1920 (9:16): IG Stories, Snapchat. The top ~115 px and
  bottom ~150 px are left empty on purpose (the apps draw their UI there).

The auto copy is a fallback. The job here is to write the headline and
summary yourself from SPC's discussion, so the post says something specific.

## Steps

1. **Pick the day.** Today → `--day 1`, tomorrow → `--day 2`, the day after
   → `--day 3` (Day 3 has only an any-severe probability). Jim saying "tomorrow"
   after midnight still means the next calendar day; check the date.

2. **First render with the auto copy:**
   ```bash
   node scripts/social.js --day 2
   ```
   It prints the risk, the auto headline and the storm window, and writes
   `social/out/<date>-day<N>-{feed,story}.png` + `<date>-day<N>.json` (the
   facts: risk, threat probabilities and hatching, regional storm window,
   each city's storm hours). If SPC has no Marginal+ risk over the region,
   say so and ask before going further. A "no severe weather" post is
   rarely what Jim wants.

3. **Read SPC's discussion** for that day:
   `https://www.spc.noaa.gov/products/outlook/day{N}otlk.html` (the text is in
   `<pre>`; `curl -s … | sed -n '/<pre>/,/<\/pre>/p' | sed 's/<[^>]*>//g'`).
   Find the section covering us: headings like *Lower MS Valley*, *East TX*,
   *ArkLaTex*, *Ark-La-Tex*, *Sabine Valley*, *LA/AR*. Note the storm mode,
   which hazard comes when (hail early and tornadoes after dark, a line with
   wind, and so on), and how confident SPC is. For Day 1 also check the NWS
   alerts and any MCDs over the region.

4. **Write the copy** to `social/out/copy-<date>-day<N>.json`:
   ```json
   {
     "headline": "Severe storms possible Tuesday evening",
     "summary": "Hail is the early threat as storms form late afternoon; damaging winds and a few tornadoes become possible after dark.",
     "timing": "Storms 6 PM – 3 AM"
   }
   ```
   - `headline`: at most ~48 characters (it wraps to two lines past that, and
     two is the limit). Say what and when: "Severe storms possible
     Tuesday night", "Line of storms arrives Wednesday morning".
   - `summary`: one or two sentences, at most ~130 characters. Cover the hazards
     in the order they matter, their timing, and where if SPC is specific
     ("south of I-20", "east of Texarkana"). Say "a few tornadoes" or "a
     couple could be strong" only when the probabilities or hatching back it
     up. The card right below shows the numbers, so don't repeat them.
   - `timing`: optional. Leave it out to keep the auto window (the hours
     when at least a third of the anchor cities have storms ≥ 40% in the NWS
     hourly). Override it when SPC's timing clearly differs. Keep it short:
     "Storms 4 PM – 2 AM", "Line ~9 PM – 1 AM".
   - `kicker`: optional, defaults to "Tuesday · Dec 22".
   - **Voice:** a local meteorologist, plain and calm. No hype ("monster",
     "brace yourselves", "nightmare"), no emoji, and no exclamation points in
     the graphic. Never overstate the risk: the copy must not contradict the
     card (a Slight Risk is "possible", not "likely"; never write "tornado
     outbreak" below Moderate).

5. **Re-render** with the copy and **look at both PNGs** (Read them):
   ```bash
   node scripts/social.js --day 2 --copy social/out/copy-2026-12-22-day2.json
   ```
   Check that the headline fits in two lines or fewer, the summary isn't clipped,
   Shreveport/Texarkana/Tyler/Monroe/Lufkin labels show, and the map isn't
   blank (a failed tile load renders grey).

6. **Caption.** Write a short post caption: 2–4 lines in the same voice
   (emoji at most one or two here, social norms are looser), "Live 24/7 on YouTube @ArkLaTexWeather"
   with no link (IG captions don't link), then a few tags:
   `#ArkLaTex #lawx #arwx #txwx #okwx` (keep only the states in the risk).
   Put it on the clipboard with PowerShell `Set-Clipboard` (terminal copy
   mangles emoji, see memory), and show it in the reply too.

7. **Hand off.** Give the two PNG paths, send both with SendUserFile so Jim can
   post from his phone, and say what changed if this is an update.

## Updates later in the day

Re-run steps 2–7. SPC's Day 1 updates come at 1300Z, 1630Z and 2000Z, and
Day 2's at 1730Z (about 11:30 AM CT). The "Updated" stamp above the headline
changes on every render, and the files are overwritten. In the caption, lead
with what changed ("Upgraded to Enhanced Risk", "Storms now arriving earlier,
around 3 PM").

## Notes

- Preview in a browser: `npm run dev`, then
  `/social.html?day=day2&format=story`. `window.SOCIAL_COPY = {…}` before
  load overrides the copy (the script does this with `addInitScript`).
- Severe weather (SPC) only for now. Winter storms and flooding (WPC ERO)
  would each need their own map layer and card.
