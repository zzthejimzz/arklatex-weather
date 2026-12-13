#!/usr/bin/env bash
# One-shot VPS provisioning. Target: Debian 12 (chromium is a real .deb there;
# on Ubuntu it's a snap, which fights systemd + Xvfb). Run as root:
#   bash deploy/setup.sh
set -euo pipefail

REPO=https://github.com/zzthejimzz/arklatex-weather.git
DIR=/opt/arklatex

# Node 24 LTS from NodeSource — Debian 12's packaged nodejs is 18, which the
# map stack's dependencies no longer support. The armored key works with
# signed-by directly, so no gpg is needed.
apt-get update
apt-get install -y --no-install-recommends ca-certificates curl
mkdir -p /etc/apt/keyrings
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o /etc/apt/keyrings/nodesource.asc
echo "deb [signed-by=/etc/apt/keyrings/nodesource.asc] https://deb.nodesource.com/node_24.x nodistro main" \
  > /etc/apt/sources.list.d/nodesource.list

apt-get update
apt-get install -y --no-install-recommends \
  chromium xvfb ffmpeg nodejs git \
  mpv pulseaudio pulseaudio-utils \
  fonts-noto-core fonts-noto-color-emoji fonts-inter

id -u arklatex &>/dev/null || useradd -r -m -d /var/lib/arklatex -s /usr/sbin/nologin arklatex

if [[ -d $DIR/.git ]]; then
  git -C "$DIR" pull --ff-only
else
  git clone "$REPO" "$DIR"
fi

cd "$DIR"
npm ci
npm run build

chmod +x deploy/stream.sh deploy/watchdog.sh deploy/yt-live-watchdog.sh deploy/data-watchdog.sh
chown -R arklatex:arklatex "$DIR"

# Env template — fill in the stream key, then start the units.
if [[ ! -f /etc/arklatex.env ]]; then
  cat > /etc/arklatex.env <<'EOF'
YOUTUBE_STREAM_KEY=paste-key-from-youtube-studio
# MUSIC_DIR=/var/lib/arklatex/music   # folder of tracks to shuffle (default shown)
# MUSIC_VOLUME=0.4                     # linear gain on the music bed
EOF
  chmod 600 /etc/arklatex.env
  mkdir -p /var/lib/arklatex/music
  chown -R arklatex:arklatex /var/lib/arklatex
  echo ">>> edit /etc/arklatex.env and drop your mp3s in /var/lib/arklatex/music/ (multiple files = shuffled)"
fi

cp deploy/systemd/*.service deploy/systemd/*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable arklatex-serve.service arklatex-stream.service \
  arklatex-watchdog.timer arklatex-yt-live-watchdog.timer arklatex-data-watchdog.timer

echo ">>> when /etc/arklatex.env is filled in:  systemctl start arklatex-serve arklatex-stream arklatex-watchdog.timer arklatex-yt-live-watchdog.timer arklatex-data-watchdog.timer"
