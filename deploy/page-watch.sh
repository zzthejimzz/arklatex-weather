#!/usr/bin/env bash
# Page-renderer watch: a stage of stream.sh, which exits (so systemd restarts
# the chain) as soon as this script does.
#
# 2027-01-01: the broadcast page's renderer process died. Chromium's main
# process, ffmpeg and RTMP all stayed up, so YouTube carried a blank white
# screen until someone noticed; the frozen-frame watchdog needs two identical
# grabs 2 minutes apart, so it can take ~4 minutes to react.
#
# Chromium's other renderers (its own UI, the idle spare) stay well under
# 200 MB, while the page with its map runs at 800+ MB. So "no renderer above
# PAGE_MIN_KB" means the page is gone. Going by size rather than one PID keeps
# a page reload that lands in a new process from looking like a crash.
#
# Exiting restarts the stream, so the ONLY exit is a confirmed disappearance:
# anything unreadable or unexpected just means it never arms, and the slower
# watchdogs still cover the stream.
PAGE_MIN_KB=${PAGE_MIN_KB:-300000}
ARM_AFTER=${ARM_AFTER:-120}  # s after launch before judging; also spaces out restarts if the page crash-loops
INTERVAL=${INTERVAL:-5}      # s between checks
MISSES=${MISSES:-3}          # consecutive misses that count as gone

# Only this service's processes: other jobs on the box run Chromium too.
PROCS=/sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup 2>/dev/null)/cgroup.procs

page_alive() {
  local pid cmd rss
  while read -r pid; do
    cmd=$(tr '\0' ' ' 2>/dev/null < "/proc/$pid/cmdline") || continue
    [[ "$cmd" == *--type=renderer* && "$cmd" != *--top-chrome-webui* ]] || continue
    rss=$(awk '/^VmRSS/ { print $2 }' "/proc/$pid/status" 2>/dev/null)
    [ "${rss:-0}" -ge "$PAGE_MIN_KB" ] && return 0
  done 2>/dev/null < "$PROCS"
  return 1
}

sleep "$ARM_AFTER"
until page_alive; do sleep "$INTERVAL"; done
echo "[page-watch] armed: page renderer found"

missed=0
while [ "$missed" -lt "$MISSES" ]; do
  sleep "$INTERVAL"
  if page_alive; then missed=0; else missed=$((missed + 1)); fi
done
echo "[page-watch] page renderer gone for $MISSES checks: restarting the stream"
exit 1
