# YouTube thumbnail + title

`arklatex-thumbnail.timer` runs `scripts/thumbnail.js --upload` three times a
day. Each run describes the stretch of time its thumbnail will be on air:

| Run (CT) | Window | Typical headlines |
|---|---|---|
| 5:30 AM | 6 AM–noon | RAINY MORNING · CLEARING SKIES · FREEZING START · SEVERE STORMS LATER TODAY |
| 12:00 PM | noon–6 PM | SUNNY & MILD · STORMS MOVING IN · SEVERE STORM THREAT |
| 6:00 PM | 6 PM–6 AM | CLEAR & COLD · FREEZING TONIGHT · SEVERE THREAT TONIGHT |

The noon and 6 PM runs also pick up SPC's 1630Z and 20Z Day 1 updates. The
script works out the window from the clock (`--part auto`), so a catch-up run
after a reboot describes the right one. Each run:

1. Reads the weather from the sources the broadcast already uses: the NWS
   **hourly** forecasts (plus each point's grid for rain/snow/ice totals and
   gusts) for the six anchor cities, SPC's categorical and tornado/wind/hail
   outlooks, WPC's excessive-rain outlook, and NWS alerts in effect during
   the window. It only counts what touches the ArkLaTex region.
   `windows.js` rolls the hours in the window into one regional summary,
   including whether rain is ending ("CLEARING SKIES: rain ending by 9 AM")
   or arriving ("STORMS MOVING IN ~3 PM") inside it.
2. Passes that to `scenario.js`. Its rules run most serious first: severe →
   winter → flooding → heat → freeze → fog → wind → rain changing → rain →
   cloudy/sunny. The
   first match sets the headline, the details pill, the badge (SPC risk or
   alert) and the background art.
3. Fills `template.html`, takes a 1280×720 screenshot with headless Chromium,
   and sets it as the thumbnail on the active live broadcast.
4. Puts the same story at the front of the video title (see below).

## Title

The channel's own title stays, and the window's weather goes in front of it:

```
🔴 Enhanced Risk: Severe Storms | ArkLaTex Weather LIVE 24/7 | Radar, Alerts & Local Forecasts
🔴 Hard Freeze Warning | ArkLaTex Weather LIVE 24/7 | Radar, Alerts & Local Forecasts
🔴 Sunny & Mild | ArkLaTex Weather LIVE 24/7 | Radar, Alerts & Local Forecasts
```

Each run removes the previous run's `🔴 … | ` before adding the new one, so
prefixes never stack. To change the channel's own title, edit it in Studio
as usual (keep the weather prefix or leave it off; the next run handles
either). Don't start your own title with 🔴, or the script will treat it as
an old weather prefix. To pin the base title instead, set `YT_BASE_TITLE` in
`/etc/arklatex.env`. The script tries the longest weather phrase first and
falls back to shorter ones, always staying under YouTube's 100-character
limit. Every run, upload or not, prints the title it would set.

## Preview locally

```bash
node scripts/thumbnail.js                     # the current window → thumbnail/out/thumbnail.jpg (+ .json with the facts)
node scripts/thumbnail.js --part night        # a specific window: am | pm | night | day (whole day)
node scripts/thumbnail.js --day tomorrow      # tomorrow morning (add --part pm etc. for the others)
node scripts/thumbnail.js --facts my.json     # render hand-edited facts to try a scenario
```

`thumbnail/out/thumbnail.json` holds the exact facts that were used. Copy it,
change a value, and render it with `--facts` to see how another day would look.

## Background art

Put images in `thumbnail/backgrounds/`. Use 16:9 scenes, around 1600×900 or
larger, with **no text**, and keep the main subject on the **right half**. The
art fills the whole frame; a dark fade over the left ~45% keeps the headline
readable.

Each scenario tries its scenes in order. A seasonal file (`storms-spring.jpg`)
beats the plain one (`storms.jpg`). Seasons are `winter` (Dec–Feb), `spring`,
`summer` and `fall`. If a scene is missing, the script logs which file it
wanted and uses the next one in the chain, then `default.jpg`. If an image
file can't be read, the script uses `default.jpg` instead.

| File | Used for | Falls back to |
|---|---|---|
| `severe` | SPC Enhanced+, severe watches, or Marginal/Slight while NWS still has storms before 6 AM | storms → rain |
| `storms` | thunderstorms likely | rain |
| `rain` | rainy day | cloudy |
| `flood` | WPC Slight+ / flood watch | rain → storms |
| `winter` | snow, ice, winter alerts | freeze |
| `freeze` | freeze warnings, lows ≤ 32° | winter → clear |
| `heat` | heat alerts, highs ≥ 98° | clear |
| `fog` | dense fog advisory | cloudy |
| `wind` | wind advisory, gusts ≥ 35 mph | cloudy → clear |
| `cloudy` | overcast quiet days | clear |
| `clearing` | rain ending inside the window | clear → cloudy |
| `clear` | sunny / partly sunny | default |
| `default` | last resort for any scene | — |

Example prompt for an AI image tool: *"Photorealistic wide 16:9 scene of the
Shreveport skyline and Red River under a dark shelf cloud with lightning,
dramatic lighting, subject on the right half, no text, no logos."* Swap the
weather for each scene.

## YouTube access (one-time)

1. Go to [console.cloud.google.com](https://console.cloud.google.com), create a
   project and enable **YouTube Data API v3**.
2. Under **OAuth consent screen**, choose External, add yourself as a test
   user, then click **Publish app** (set it to *In production*). If you skip
   publishing, Google expires the refresh token after 7 days and the daily job
   quietly stops working. Leaving the app unverified is fine for your own
   channel; you'll click through a warning screen once.
3. Under **Credentials → Create credentials → OAuth client ID**, pick
   **Desktop app**.
4. On your PC, run `node scripts/youtube-auth.js <client_id> <client_secret>`.
   Sign in as the channel owner and allow access. Paste the three `YT_*`
   lines it prints into `/etc/arklatex.env` on the VPS.

The channel needs to be phone-verified before it can use custom thumbnails.
Each run uses 102 of YouTube's 10,000 daily quota units (thumbnail 51, title 51),
so three runs a day use about 306.

## Turn on the timer (VPS)

```bash
cp /opt/arklatex/deploy/systemd/arklatex-thumbnail.* /etc/systemd/system/
systemctl daemon-reload
systemctl start arklatex-thumbnail.service      # one run now; check the result
journalctl -u arklatex-thumbnail -n 20
systemctl enable --now arklatex-thumbnail.timer
```
