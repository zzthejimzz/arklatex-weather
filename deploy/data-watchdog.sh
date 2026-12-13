#!/usr/bin/env bash
# Stale-data watchdog, run every 2 minutes by arklatex-data-watchdog.timer.
#
# 2026-12-13: for 3 hours every fetch from the broadcast page failed -- alerts,
# radar, SPC outlooks, even same-origin /proxy.php -- while the box reached
# every upstream fine. The page kept animating on cached state, so the frozen-
# frame watchdog saw motion, ffmpeg/RTMP were healthy, YouTube showed live, and
# the in-page watchdog read "loops attempting, never succeeding" as an upstream
# outage and (correctly, by design) declined to reload. Only the chip's amber
# "data as of 11:33 PM" told the truth. `systemctl restart` fixed it at once.
#
# The page now POSTs its alerts freshness to serve.js every minute (health.js
# startBeacon). This reads it back and restarts the stream when either:
#   - the reports stop: the page can't even reach its own server, or
#   - alerts are stale while THIS box can fetch the same NWS alerts URL --
#     so it's the browser, not NWS. A genuine NWS outage never restarts.
# Cooldown + rolling cap keep a fault a restart can't fix from bouncing the
# stream all night; the cap emails instead.
#
# DRY_RUN=1 logs the decision without restarting, emailing or recording it.
set -euo pipefail

SERVE=${SERVE:-http://127.0.0.1:8080}
DRY_RUN=${DRY_RUN:-0}
ALERTS_URL='https://api.weather.gov/alerts/active?status=actual&area=AR,LA,TX,OK' # = src/data/alerts.js
UA='ArkLaTexWeatherLive data-watchdog'

GRACE=600          # s after a stream or serve (re)start before judging (boot + first beacons)
BEACON_STALE=600   # s without a page report
ALERTS_STALE=1200  # s since the page's last good alerts poll
COOLDOWN=1800      # s between auto-restarts
MAX_PER_WINDOW=3   # auto-restarts allowed per rolling WINDOW
WINDOW=21600       # 6 h
RESTARTS_FILE=/run/arklatex-datawatch.restarts # epoch per auto-restart
CAPPED_FILE=/run/arklatex-datawatch.capped     # epoch of the last "cap reached" email
ENV_FILE=/etc/arklatex/healthcheck.env         # reuse the healthcheck Gmail relay

log() { echo "data-watchdog: $*"; }

# Best-effort email through the healthcheck's Gmail relay -- never aborts.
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
    echo "Beacon: $status_line"
  } > "$msg"
  curl -fsS -m 30 --ssl-reqd --url 'smtps://smtp.gmail.com:465' \
    --mail-from "$GMAIL_USER" --mail-rcpt "$MAIL_TO" \
    --user "$GMAIL_USER:$GMAIL_APP_PASSWORD" \
    --upload-file "$msg" >/dev/null 2>&1 \
    && log "alert emailed: $subject" || log "alert email FAILED: $subject"
  rm -f "$msg"
}

now=$(date +%s)

systemctl is-active --quiet arklatex-stream.service || { log "stream not active -- systemd's job, no action"; exit 0; }
started=$(date -d "$(systemctl show -p ActiveEnterTimestamp --value arklatex-stream.service)" +%s 2>/dev/null || echo "$now")
if [ "$((now - started))" -lt "$GRACE" ]; then
  log "stream up $((now - started))s < ${GRACE}s -- still booting, no action"
  exit 0
fi

status=$(curl -fsS -m 10 "$SERVE/beacon" 2>/dev/null) || { log "serve.js unreachable -- systemd's job, no action"; exit 0; }
val() { awk -F= -v k="$1" '$1 == k { print $2 }' <<<"$status"; }
serve_up=$(val serve_uptime_s); beacon_age=$(val beacon_age_s); alerts_age=$(val alerts_age_s)
status_line="serve_up=${serve_up}s beacon_age=${beacon_age}s alerts_age=${alerts_age}s"
if ! [[ "$serve_up" =~ ^[0-9]+$ && "$beacon_age" =~ ^-?[0-9]+$ && "$alerts_age" =~ ^-?[0-9]+$ ]]; then
  log "unparseable /beacon response -- no action: $(tr '\n' ' ' <<<"$status")"
  exit 0
fi

# serve.js keeps the report in memory: right after its own restart there may
# legitimately be none yet.
if [ "${serve_up:-0}" -lt "$GRACE" ]; then
  log "serve.js up ${serve_up}s < ${GRACE}s -- no report history yet, no action ($status_line)"
  exit 0
fi

reason=""
if [ "$beacon_age" -lt 0 ] || [ "$beacon_age" -gt "$BEACON_STALE" ]; then
  reason="page has not reported in ${beacon_age}s (-1 = never) -- its network looks dead"
elif [ "$alerts_age" -gt "$ALERTS_STALE" ]; then
  code=$(curl -s -o /dev/null -m 15 -A "$UA" -w '%{http_code}' "$ALERTS_URL" || echo 000)
  if [ "$code" != 200 ]; then
    log "page alerts ${alerts_age}s stale but this box gets HTTP $code from NWS too -- upstream outage, no action"
    exit 0
  fi
  reason="page alerts ${alerts_age}s stale while this box fetches NWS fine -- browser fetches are failing"
fi

if [ -z "$reason" ]; then
  rm -f "$CAPPED_FILE"
  log "ok ($status_line)"
  exit 0
fi
log "$reason"
if [ "$DRY_RUN" = 1 ]; then
  log "DRY_RUN -- would restart (subject to cooldown/cap); no action"
  exit 0
fi

last=$(tail -n1 "$RESTARTS_FILE" 2>/dev/null || echo 0)
if [ "$((now - last))" -lt "$COOLDOWN" ]; then
  log "within cooldown ($((now - last))s < ${COOLDOWN}s since last restart) -- waiting"
  exit 0
fi

recent=$(awk -v cutoff=$((now - WINDOW)) '$1 >= cutoff' "$RESTARTS_FILE" 2>/dev/null || true)
count=$(printf '%s\n' "$recent" | grep -c . || true)
if [ "$count" -ge "$MAX_PER_WINDOW" ]; then
  log "restart cap reached ($count in $((WINDOW / 3600))h) -- NOT restarting; needs manual attention"
  # One email per stretch of trouble, not one every 2 minutes.
  if [ ! -f "$CAPPED_FILE" ]; then
    echo "$now" > "$CAPPED_FILE"
    notify "[ArkLaTex CRITICAL] stream data still stale after $count auto-restarts -- MANUAL ATTENTION NEEDED"
  fi
  exit 0
fi

log "restarting arklatex-stream ($status_line, restarts_in_window=$count)"
{ printf '%s\n' "$recent"; echo "$now"; } | grep -v '^$' > "$RESTARTS_FILE"
systemctl restart arklatex-stream.service
notify "[ArkLaTex WARNING] stream auto-restarted -- $reason"
