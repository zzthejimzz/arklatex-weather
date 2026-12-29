#!/usr/bin/env bash
# YouTube-liveness watchdog, run every 3 minutes by arklatex-yt-live-watchdog.timer.
#
# systemd Restart= catches a dead process; watchdog.sh catches a wedged renderer
# (two identical frame grabs). Neither catches the failure seen 2026-08-03: the
# renderer was animating, ffmpeg was pushing a healthy 6 Mbps, TCP/1935 was
# ESTABLISHED and bytes were flowing -- yet YouTube's broadcast was orphaned and
# the channel sat on "Preparing stream" indefinitely. Every box-local signal
# looked fine, so the only authority on "are we actually live" is YouTube itself.
#
# This probes the public /live page and, ONLY after several unambiguous "not
# live" reads, restarts the stream to force a fresh RTMP session (the manual fix
# that worked). Guardrails (streak threshold, cooldown, hourly cap, treating any
# unreachable/bot-blocked probe as inconclusive) keep it from ever bouncing a
# stream that is actually healthy.
#
# 2026-08-13: YouTube began intermittently serving this datacenter IP a bot wall
# ("Sign in to confirm you're not a bot" / playabilityStatus LOGIN_REQUIRED).
# That page STILL embeds ytInitialPlayerResponse, so the marker guard below
# passed it as a real channel page; it just lacked "isLive":true, so every
# challenge got miscounted as "not live" and the watchdog bounced a perfectly
# healthy stream every cooldown window (3 needless restarts, 07:16/07:31/07:46) --
# and each restart was what actually dropped the channel to "Preparing stream".
# Fix: detect the login/consent/anti-abuse interstitial explicitly and treat it
# as inconclusive, BEFORE the isLive check, so a gated page can neither be read
# as "not live" nor be trusted for a stray embedded "isLive":true.
#
# 2026-09-02: a genuine ffmpeg RTMP drop (broken pipe) orphaned the broadcast,
# and this watchdog correctly saw "not live" -- but its only tool, a quick
# `systemctl restart`, came back "Preparing stream" every time (03:51/04:06/04:21),
# burned the hourly restart cap, and then just emailed CRITICAL and gave up.
# Manual cold-stop (stop, wait 3min, start) fixed it on the first try, same as
# the 2026-08-03 incident this watchdog was built for. Quick restart has a 0/5
# track record against orphaned "Preparing stream" across both incidents -- it
# only clears a dead-process-style failure, not this one. So once the quick-
# restart cap is exhausted, escalate automatically to cold-stop-wait-restart
# (see the ESCALATION_* block below) instead of just alerting and stopping.
#
# 2026-09-02, second incident same day: the stream was actually fine and live
# for 3+ hours (04:46-08:03), but YouTube bot-walled this box's probe for the
# entire window (65 straight "inconclusive" reads). Inconclusive reads never
# touch the fail streak, so a stale count of 8 from before the blackout just
# sat there. The instant the bot wall lifted, one single post-blackout
# "not live" read pushed the stale count past FAIL_THRESHOLD and force-
# restarted an already-healthy stream. Fix: FAILS_FILE now also stores when
# it was last incremented, and a gap longer than FAIL_STALE_AFTER resets the
# streak to start fresh instead of resuming a stale count.
#
# 2026-12-29: a VPS reboot ended the broadcast and YouTube never made a new one,
# so ffmpeg pushed healthy video at nothing and neither restarts nor cold stops
# could help. The API is now asked first (scripts/youtube-live.js): it isn't
# bot-walled and can tell "no broadcast exists" (create one, then restart so its
# auto-start fires) from "exists but hasn't started" (just restart). The page
# probe and restart ladder below remain for when the API can't answer or no
# video is reaching YouTube. The page check also moved from "isLive" to
# "isLiveNow": an upcoming broadcast's waiting room carries "isLive":true too.
set -euo pipefail

CHANNEL_URL="https://www.youtube.com/@ArkLaTexWeather/live"
UA="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"

FAILS_FILE=/run/arklatex-ytlive.fails       # "count last_seen_epoch" of clear "not live" reads
RESTARTS_FILE=/run/arklatex-ytlive.restarts # epoch timestamp per auto-restart
FAIL_THRESHOLD=3    # consecutive "not live" reads before acting (~9 min @ 3-min cadence)
FAIL_STALE_AFTER=600 # seconds: a gap this long since the last increment (bot-wall
                      # blackout, curl error, etc.) invalidates the streak so far --
                      # tolerates one missed 3-min check, not an hours-long blind spell
COOLDOWN=900        # seconds to wait after a restart before another (15 min)
MAX_PER_HOUR=3      # hard cap on quick auto-restarts within a rolling hour
ENV_FILE=/etc/arklatex/healthcheck.env      # reuse the healthcheck Gmail relay

# Escalation tier: once quick restarts are exhausted (MAX_PER_HOUR reached) and
# the channel is still not live, try a cold-stop-wait-restart instead of just
# alerting. Rate-limited separately and more conservatively than quick restarts
# since it takes the stream fully down for COLD_STOP_WAIT seconds -- a real
# prolonged outage should still page a human rather than cold-cycle forever.
ESCALATIONS_FILE=/run/arklatex-ytlive.escalations # epoch timestamp per escalation
COLD_STOP_WAIT=180        # seconds to sit stopped before restarting (3 min; 10s was proven not enough)
ESCALATION_COOLDOWN=1200  # seconds between escalations (20 min)
MAX_ESCALATIONS_PER_HOUR=2
POST_ESCALATION_PROBE_WAIT=90 # seconds to wait before re-probing to confirm recovery

# API repair tier. Creations are counted on disk, not in /run, so a reboot loop
# can't litter the channel with public videos.
APP_DIR=/opt/arklatex
APP_ENV=/etc/arklatex.env
CREATES_FILE=/var/lib/arklatex/ytlive.creates # epoch timestamp per broadcast created
MAX_CREATES=3             # per rolling CREATE_WINDOW
CREATE_WINDOW=21600       # 6 h
CONFIRM_WAIT=45           # re-check after this long: YouTube may be making its own
NUDGE_GAP=25              # seconds stopped, so YouTube sees video stop then begin
NUDGE_COOLDOWN=300
NUDGES_FILE=/run/arklatex-ytlive.nudges
ALERT_FILE=/run/arklatex-ytlive.alert
ALERT_EVERY=3600          # repeat "needs attention" mail at most hourly

log() { echo "yt-live-watchdog: $*"; }

# Email via the same Gmail SMTP relay the healthcheck uses. Best-effort: a failed
# send must never abort the watchdog.
notify() {
  local subject="$1"
  [ -f "$ENV_FILE" ] || return 0
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  [ -n "${GMAIL_USER:-}" ] && [ -n "${GMAIL_APP_PASSWORD:-}" ] && [ -n "${MAIL_TO:-}" ] || return 0
  local msg; msg=$(mktemp)
  {
    echo "From: ArkLaTex Monitor <$GMAIL_USER>"
    echo "To: $MAIL_TO"
    echo "Subject: $subject"
    echo "Date: $(date -R)"
    echo "Content-Type: text/plain; charset=UTF-8"
    echo
    echo "$subject"
    echo
    echo "Host: $(hostname)   Time: $(date -R)"
    echo "Probe: $CHANNEL_URL"
  } > "$msg"
  curl -fsS -m 30 --ssl-reqd --url 'smtps://smtp.gmail.com:465' \
    --mail-from "$GMAIL_USER" --mail-rcpt "$MAIL_TO" \
    --user "$GMAIL_USER:$GMAIL_APP_PASSWORD" \
    --upload-file "$msg" >/dev/null 2>&1 \
    && log "alert emailed: $subject" || log "alert email FAILED: $subject"
  rm -f "$msg"
}

# --- ask the API -----------------------------------------------------------
yt() { timeout 90 node --env-file="$APP_ENV" "$APP_DIR/scripts/youtube-live.js" "$1"; }

alert_hourly() {
  local t; t=$(date +%s)
  [ "$((t - $(cat "$ALERT_FILE" 2>/dev/null || echo 0)))" -ge "$ALERT_EVERY" ] || return 0
  echo "$t" > "$ALERT_FILE"
  notify "$1"
}

# Restart with a gap so a waiting broadcast's auto-start fires, then confirm.
nudge() {
  local t; t=$(date +%s)
  if [ "$((t - $(cat "$NUDGES_FILE" 2>/dev/null || echo 0)))" -lt "$NUDGE_COOLDOWN" ]; then
    log "broadcast is waiting but was nudged recently -- giving it time"
    return 0
  fi
  echo "$t" > "$NUDGES_FILE"
  log "restarting the stream to trigger the broadcast's auto-start"
  trap 'systemctl start arklatex-stream.service' EXIT
  systemctl stop arklatex-stream.service
  sleep "$NUDGE_GAP"
  systemctl start arklatex-stream.service
  trap - EXIT
  local i s
  for i in $(seq 1 12); do
    sleep 10
    s=$(yt status) || continue
    if [ "${s%% *}" = live ]; then
      rm -f "$FAILS_FILE" "$ALERT_FILE"
      log "channel is live again ($s)"
      systemctl start --no-block arklatex-thumbnail.service || true
      notify "[ArkLaTex RECOVERED] YouTube broadcast restored -- live at https://www.youtube.com/watch?v=${s##* }"
      return 0
    fi
  done
  log "still not live after the restart"
  alert_hourly "[ArkLaTex CRITICAL] broadcast exists but would not start -- MANUAL ATTENTION NEEDED"
}

if api=$(yt status); then
  read -r state ingest _ <<<"$api"
  if [ "$state" != live ] && [ "$state" != starting ] && [ "$ingest" = active ]; then
    log "API: $api -- confirming in ${CONFIRM_WAIT}s"
    sleep "$CONFIRM_WAIT"
    api=$(yt status) || { log "API stopped answering -- no action"; exit 0; }
    read -r state ingest _ <<<"$api"
  fi
  case "$state:$ingest" in
    live:*)
      rm -f "$FAILS_FILE" "$ALERT_FILE"
      log "channel is live (API) -- ok"
      exit 0 ;;
    starting:*)
      log "broadcast is starting -- no action"
      exit 0 ;;
    waiting:active)
      nudge
      exit 0 ;;
    manual:active)
      log "a broadcast without auto-start is waiting -- leaving it alone"
      alert_hourly "[ArkLaTex WARNING] not live: a broadcast is set up without auto-start -- press Go Live in YouTube Studio"
      exit 0 ;;
    missing:active)
      now=$(date +%s)
      made=$(awk -v cutoff=$((now - CREATE_WINDOW)) '$1 >= cutoff' "$CREATES_FILE" 2>/dev/null || true)
      if [ "$(printf '%s\n' "$made" | grep -c . || true)" -ge "$MAX_CREATES" ]; then
        log "broadcast missing but $MAX_CREATES were already created recently -- not creating more"
        alert_hourly "[ArkLaTex CRITICAL] no YouTube broadcast, and the auto-create limit is reached -- MANUAL ATTENTION NEEDED"
        exit 0
      fi
      # Counted before the attempt: a create that errors may still have happened.
      { printf '%s\n' "$made"; echo "$now"; } | grep -v '^$' > "$CREATES_FILE"
      if api=$(yt create); then
        log "create: $api"
        # A fresh broadcast always needs its own restart, whatever came before.
        [ "${api%% *}" = waiting ] && { rm -f "$NUDGES_FILE"; nudge; }
      else
        log "could not create a broadcast"
        alert_hourly "[ArkLaTex CRITICAL] no YouTube broadcast and creating one failed -- MANUAL ATTENTION NEEDED"
      fi
      exit 0 ;;
  esac
  # Not live and no video arriving: a box-side problem, so use the restart ladder.
  log "API: $api -- no video reaching YouTube"
  api_not_live=1
else
  log "API unavailable -- falling back to the public page"
  api_not_live=0
fi

# --- probe the public page (only when the API couldn't answer) --------------
if [ "$api_not_live" = 0 ]; then
html=$(curl -sS -A "$UA" -H "Accept-Language: en-US,en;q=0.9" \
         --cookie "CONSENT=YES+1" -m 20 -L "$CHANNEL_URL" 2>/dev/null) || {
  log "probe failed (curl/network error) -- inconclusive, no action"
  exit 0
}

# A bot-block / consent / challenge page returns HTTP 200 but is not the channel
# page. Require a marker that only the real watch/channel page carries, so such a
# response is treated as inconclusive -- never mistaken for "not live".
if ! grep -q "ytInitialPlayerResponse" <<<"$html"; then
  log "probe returned a non-channel page (bot/consent?) -- inconclusive, no action"
  exit 0
fi

# A login/consent/anti-abuse interstitial DOES still embed ytInitialPlayerResponse,
# so it slips past the marker guard above. It carries a LOGIN_REQUIRED playability
# status or the "not a bot" challenge text and cannot report our real live state --
# treat it as inconclusive. Checked BEFORE isLive so a stray embedded "isLive":true
# on such a page can't produce a false positive either.
if grep -qE 'LOGIN_REQUIRED|Sign in to confirm you|consent\.youtube\.com|/sorry/' <<<"$html"; then
  log "probe hit a login/consent/anti-abuse interstitial (IP flagged as bot) -- inconclusive, no action"
  exit 0
fi

if grep -q '"isLiveNow":true' <<<"$html"; then
  [ -f "$FAILS_FILE" ] && rm -f "$FAILS_FILE"   # healthy: clear the streak
  log "channel is live -- ok"
  exit 0
fi
fi

# --- clear "not live": count it --------------------------------------------
now=$(date +%s)
read -r prev_fails prev_seen <<<"$(cat "$FAILS_FILE" 2>/dev/null || echo "0 0")"
prev_fails=${prev_fails:-0}
prev_seen=${prev_seen:-0}
if [ "$((now - prev_seen))" -gt "$FAIL_STALE_AFTER" ]; then
  # Too long since the last clear "not live" read (e.g. hours of bot-wall
  # blackout) -- that old streak no longer proves anything about right now, so
  # a single fresh "not live" starts a brand new streak instead of instantly
  # tripping the threshold. Confirmed needed 2026-09-02: a stale streak of 8
  # sitting untouched through 3+ hours of bot-walled probes combined with one
  # post-blackout "not live" read to force-restart an already-healthy stream.
  [ "$prev_fails" -gt 0 ] && log "previous streak ($prev_fails) is stale ($((now - prev_seen))s > ${FAIL_STALE_AFTER}s) -- resetting"
  prev_fails=0
fi
fails=$((prev_fails + 1))
echo "$fails $now" > "$FAILS_FILE"
log "channel NOT live -- consecutive=$fails/$FAIL_THRESHOLD"
[ "$fails" -ge "$FAIL_THRESHOLD" ] || exit 0

# --- guardrails before restarting ------------------------------------------
last=$(tail -n1 "$RESTARTS_FILE" 2>/dev/null || echo 0)
if [ "$((now - last))" -lt "$COOLDOWN" ]; then
  log "within cooldown ($((now - last))s < ${COOLDOWN}s since last restart) -- waiting"
  exit 0
fi

# Rolling-hour cap: keep only restarts from the last hour, then count them.
recent=$(awk -v cutoff=$((now - 3600)) '$1 >= cutoff' "$RESTARTS_FILE" 2>/dev/null || true)
count=$(printf '%s\n' "$recent" | grep -c . || true)
if [ "$count" -ge "$MAX_PER_HOUR" ]; then
  # Quick restarts are exhausted. A quick `systemctl restart` has never once
  # cleared a truly orphaned "Preparing stream" broadcast (2026-08-03, 2026-09-02)
  # -- only a cold stop with a multi-minute gap has. Escalate to that, gated by
  # its own separate cooldown/cap so a genuine prolonged outage still pages a
  # human instead of cold-cycling the stream indefinitely.
  last_escalation=$(tail -n1 "$ESCALATIONS_FILE" 2>/dev/null || echo 0)
  recent_esc=$(awk -v cutoff=$((now - 3600)) '$1 >= cutoff' "$ESCALATIONS_FILE" 2>/dev/null || true)
  esc_count=$(printf '%s\n' "$recent_esc" | grep -c . || true)

  if [ "$((now - last_escalation))" -lt "$ESCALATION_COOLDOWN" ]; then
    log "restart cap reached ($count in last hour); escalation on cooldown ($((now - last_escalation))s < ${ESCALATION_COOLDOWN}s) -- NOT restarting; needs manual attention"
    notify "[ArkLaTex CRITICAL] stream STILL not live after ${MAX_PER_HOUR} auto-restarts in the last hour -- MANUAL ATTENTION NEEDED"
    exit 0
  fi

  if [ "$esc_count" -ge "$MAX_ESCALATIONS_PER_HOUR" ]; then
    log "restart cap reached ($count in last hour); escalation cap also reached ($esc_count in last hour) -- NOT restarting; needs manual attention"
    notify "[ArkLaTex CRITICAL] stream STILL not live after repeated auto-restarts and a cold-restart escalation -- MANUAL ATTENTION NEEDED"
    exit 0
  fi

  log "restart cap reached ($count in last hour) -- escalating to cold-stop-wait-restart"
  notify "[ArkLaTex WARNING] quick restarts exhausted -- escalating to a cold stop (~${COLD_STOP_WAIT}s down) to clear an orphaned broadcast"
  { printf '%s\n' "$recent_esc"; echo "$now"; } | grep -v '^$' > "$ESCALATIONS_FILE"
  { printf '%s\n' "$recent"; echo "$now"; } | grep -v '^$' > "$RESTARTS_FILE"
  rm -f "$FAILS_FILE"

  systemctl stop arklatex-stream.service
  sleep "$COLD_STOP_WAIT"
  systemctl start arklatex-stream.service
  sleep "$POST_ESCALATION_PROBE_WAIT"

  recheck=$(curl -sS -A "$UA" -H "Accept-Language: en-US,en;q=0.9" \
              --cookie "CONSENT=YES+1" -m 20 -L "$CHANNEL_URL" 2>/dev/null || true)
  if grep -q '"isLiveNow":true' <<<"$recheck"; then
    log "cold-stop-wait-restart recovered the stream"
    notify "[ArkLaTex RECOVERED] cold-restart escalation cleared the orphaned broadcast -- channel is live again"
  else
    log "cold-stop-wait-restart did NOT bring the channel back live"
    notify "[ArkLaTex CRITICAL] cold-restart escalation did not bring the channel back live -- MANUAL ATTENTION NEEDED"
  fi
  exit 0
fi

# --- restart: force a fresh RTMP session -----------------------------------
log "restarting arklatex-stream (fails=$fails, restarts_last_hour=$count)"
{ printf '%s\n' "$recent"; echo "$now"; } | grep -v '^$' > "$RESTARTS_FILE"
rm -f "$FAILS_FILE"
systemctl restart arklatex-stream.service
notify "[ArkLaTex WARNING] stream auto-restarted -- YouTube showed NOT live for ${FAIL_THRESHOLD} consecutive checks. Fresh RTMP session forced; should be back within ~30s."
