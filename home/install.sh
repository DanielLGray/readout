#!/bin/bash
# Readout at home, on Linux Mint, Ubuntu, Debian or a Raspberry Pi (64-bit Raspberry Pi OS Lite, Trixie):
# one command sets it all up.
#
#   curl -fsSL https://raw.githubusercontent.com/DanielLGray/readout/main/home/install.sh | sudo bash
#
# (or wget -qO- in place of curl -fsSL), or, from a copy of the repository:  sudo bash home/install.sh
# Run it again any time (sudo readout reinstall): it brings what's there up to date and keeps your data and keys.
# What it does, step by step, is in home/README.md.
#
# Everything is inside main(), which runs on the very last line. Piped into bash, the script runs as it
# arrives, so a download cut short partway runs nothing, and no command inside can read the rest of the
# script as its input.
main() {
set -euo pipefail
cd /                                             # wherever it was started from, e.g. a private home folder
# a Mac's terminal sends its own language settings over SSH (often one the Pi doesn't have, so apt warns
# "Setting locale failed"): this one is always there
export LC_ALL=C.UTF-8
export DEBIAN_FRONTEND=noninteractive        # apt never stops to ask a question

BASE=${READOUT_BASE:-/var/lib/readout}           # Readout's code, data, history and Python packages
ETC=${READOUT_ETC:-/etc/readout}                 # the keys, and where things are
LIB=${READOUT_LIB:-/usr/local/lib/readout}       # the updater and the timer maker (copies, run as root)
BIN=${READOUT_BIN:-/usr/local/bin}               # the readout command
UNITS=${READOUT_UNITS:-/etc/systemd/system}
RUSER=${READOUT_USER:-readout}
PORT=${READOUT_PORT:-8780}
REPO=${READOUT_REPO_URL:-https://github.com/DanielLGray/readout.git}
APP="$BASE/app"; VENV="$BASE/venv"; STATE="$BASE/state"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }
can_ask() { [ -z "${READOUT_NONINTERACTIVE:-}" ] && { : < /dev/tty; } 2>/dev/null; }
ask() {                                            # ask "question" y|n (the default)
  local a
  can_ask || { [ "$2" = y ]; return; }
  read -r -p "$1 [$([ "$2" = y ] && echo Y/n || echo y/N)] " a < /dev/tty || a=""
  [[ ${a:-$2} =~ ^[Yy] ]]
}
as() { runuser -u "$RUSER" -- "$@"; }
sysd() { if [ -n "${READOUT_SKIP_SYSTEMD:-}" ]; then echo "  (skipped: systemctl $*)"; else systemctl "$@"; fi; }

# a Raspberry Pi needs the 64-bit system: on 32-bit, Pillow, PyYAML and cffi don't come ready-built and
# would have to be compiled on the Pi (slow, and Pillow without WebP pictures)
arch=$(dpkg --print-architecture 2>/dev/null || uname -m)
case "$arch" in
  armhf|armel|armv6l|armv7l|i386)
    die "this computer runs a 32-bit system ($arch). Readout needs a 64-bit one: on a Raspberry Pi, write
  Raspberry Pi OS Lite (64-bit) to the card with Raspberry Pi Imager (a Pi 3, 4, 5, 400 or Zero 2 W runs it)." ;;
esac
model=""
[ -r /proc/device-tree/model ] && model=$(tr -d '\0' < /proc/device-tree/model)

[ "$(id -u)" -eq 0 ] || die "run it with sudo"
[ -n "${READOUT_SKIP_APT:-}" ] || command -v apt-get >/dev/null || die "this is for Linux Mint, Ubuntu or Debian (it uses apt)"
[ -n "${READOUT_SKIP_SYSTEMD:-}" ] || [ -d /run/systemd/system ] || die "this needs systemd (Linux Mint has it)"

[ -n "$model" ] && echo "This is a $model ($arch)."
mem=$(awk '/^MemTotal:/ {print int($2 / 1024)}' /proc/meminfo 2>/dev/null || echo 0)
[ "$mem" -gt 0 ] && [ "$mem" -lt 900 ] && echo "Note: it has ${mem} MB of memory, so Readout's jobs will take turns, one at a time (each fits on its own)."

say "1/7  Packages: git, Python and curl"
if [ -z "${READOUT_SKIP_APT:-}" ]; then
  wait_clock
  apt_get update -qq
  apt_get install -y -qq git python3 python3-venv curl ca-certificates >/dev/null
fi
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' \
  || die "Readout needs Python 3.11 or newer; this computer has $(python3 -V 2>&1). Linux Mint 22 or newer has it."

say "2/7  A user of its own (readout): the jobs read feeds from the internet, so they can't reach your files"
id "$RUSER" >/dev/null 2>&1 || useradd --system --user-group --home-dir "$BASE" --shell /usr/sbin/nologin "$RUSER"
install -d -o "$RUSER" -g "$RUSER" -m 0750 "$BASE" "$STATE"

say "3/7  Readout, from GitHub"
if [ -d "$APP/.git" ]; then
  echo "  Already here (the hourly update keeps it current)."
else
  as env GIT_TERMINAL_PROMPT=0 git clone --quiet --branch main "$REPO" "$APP"
  as git -C "$APP" switch --quiet -c home         # this computer's saves go on a branch of its own
fi

say "4/7  Python packages (exact versions, checked against their published hashes)"
[ -x "$VENV/bin/python" ] || as python3 -m venv "$VENV"
as bash -c 'cd "$1" && "$2/bin/pip" install --quiet --disable-pip-version-check --require-hashes -r requirements.txt -r requirements-notify.txt' _ "$APP" "$VENV"

say "5/7  The readout command, and the keys"
install -d -m 0755 "$ETC" "$LIB" "$BIN"
cat > "$ETC/home.conf" <<EOF
# where Readout at home lives (written by home/install.sh)
BASE=$BASE
ETC=$ETC
LIB=$LIB
BIN=$BIN
UNITS=$UNITS
RUSER=$RUSER
PORT=$PORT
EOF
chmod 0644 "$ETC/home.conf"
[ -f "$ETC/keys.env" ] || echo "# Readout's keys (sudo readout keys)" > "$ETC/keys.env"
chown root:"$RUSER" "$ETC/keys.env"; chmod 0640 "$ETC/keys.env"
install -m 0755 "$APP/home/update.sh" "$LIB/update.sh"
install -m 0644 "$APP/home/units.py" "$LIB/units.py"
install -m 0755 "$APP/home/readout" "$BIN/readout"
if ! grep -q '^NCBI_EMAIL=' "$ETC/keys.env"; then
  if can_ask; then
    echo "The papers jobs need your email address for PubMed; the rest are optional. (Change them later: sudo readout keys)"
    "$BIN/readout" keys
  else
    echo "  Set them next, in a terminal: sudo readout keys"
  fi
fi

say "6/7  The web service and the schedules"
python3 "$LIB/units.py" "$APP" "$UNITS" --base "$BASE" --etc "$ETC" --lib "$LIB" --user "$RUSER" --port "$PORT" | sed 's/^+/  schedule: /; s/^-/  removed: /'
# no clock that keeps time while it's off (most Raspberry Pis): the schedules wait until the network has
# set the time after a boot, so a job doesn't judge what's due by a clock that's hours or days behind
if [[ "$model" == Raspberry\ Pi* ]] && systemctl is-enabled --quiet systemd-timesyncd.service 2>/dev/null; then
  sysd enable systemd-time-wait-sync.service >/dev/null 2>&1 || true
fi
sysd daemon-reload
sysd enable --now readout-web.service readout-update.timer
for t in "$UNITS"/readout-*.timer; do sysd enable --now "$(basename "$t")" >/dev/null; done
sysd restart readout-web.service
sysd start --no-block readout-now@settings.service readout-now@news.service    # fresh news and settings to start with

say "7/7  Your phone: Tailscale"
if [ -n "${READOUT_SKIP_TAILSCALE:-}" ]; then
  echo "  (skipped)"
else
  if ! command -v tailscale >/dev/null; then
    if ask "Install Tailscale now? It's free for personal use and lets only your own devices reach Readout." y; then
      curl -fsSL https://tailscale.com/install.sh | sh
    else
      echo "  Later: curl -fsSL https://tailscale.com/install.sh | sh, then sudo readout url"
    fi
  fi
  command -v tailscale >/dev/null && { "$BIN/readout" url || true; }
fi

say "Readout is running on this computer."
cat <<EOF
  On your iPhone:
   1. Install Tailscale from the App Store and sign in with the same account (turn on VPN On Demand in its
      settings, so it connects by itself).
   2. In your current Readout: Tune → You → Back up (your saved papers, notes and settings).
   3. Open the address above in Safari, then Share → Add to Home Screen; open it from there.
   4. Tune → You → Back up → Restore, and pick that file. Then turn notifications on again in Tune → Today → Alerts.

  On this computer: readout status, readout run news, readout keys, readout url (more: readout help).
EOF
}

# apt-get, waiting while the system's own updater has apt busy (often in the first minutes after a Pi
# starts). DPkg::Lock::Timeout covers installing, but not "apt-get update", which would stop at once with
# "Could not get lock": so that's tried again every 5 seconds, for up to 10 minutes.
apt_get() {
  local i err rc
  err=$(mktemp)
  for i in $(seq 120); do
    rc=0; apt-get -o DPkg::Lock::Timeout=600 "$@" 2>"$err" || rc=$?
    if [ "$rc" -eq 0 ] || ! grep -qE "Could not get lock|Unable to lock" "$err"; then
      cat "$err" >&2; rm -f "$err"; return "$rc"
    fi
    [ "$i" -eq 1 ] && echo "  Waiting for the system's own software update to finish (up to 10 minutes)..."
    sleep 5
  done
  cat "$err" >&2; rm -f "$err"; return 1
}

# A Raspberry Pi has no clock that keeps time while it's off. Until the network sets it, apt turns the
# package lists down as "not valid yet", so this waits up to 2 minutes for the time to be set.
wait_clock() {
  local i
  command -v timedatectl >/dev/null || return 0
  [ "$(timedatectl show -p NTP --value 2>/dev/null)" = yes ] || return 0
  for i in $(seq 40); do
    [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" = yes ] && return 0
    [ "$i" -eq 1 ] && echo "  Waiting for the clock to be set from the internet..."
    sleep 3
  done
  echo "  The clock still isn't set; trying anyway."
}

main "$@"
