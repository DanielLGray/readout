#!/bin/bash
# Readout at home: bring in Readout's latest code from GitHub (readout-update.timer, hourly; or `readout update`).
# Installed by home/install.sh as /usr/local/lib/readout/update.sh. It runs as root, but everything in the
# repository happens as the readout user. This computer's saves stay on its own branch ("home"); a data
# file that both sides changed keeps this computer's copy.
set -euo pipefail
. /etc/readout/home.conf                              # BASE, RUSER, LIB, UNITS, PORT, ETC
APP="$BASE/app"; STATE="$BASE/state"; VENV="$BASE/venv"
as() { runuser -u "$RUSER" -- "$@"; }
cd "$APP"

old=$(as git rev-parse HEAD)
if ! as env GIT_TERMINAL_PROMPT=0 git fetch --quiet origin main; then
  echo "Couldn't reach GitHub; trying again next hour"; exit 0
fi
if as git merge-base --is-ancestor origin/main HEAD; then echo "Already up to date"; exit 0; fi
# one at a time with the jobs' saves (the same lock)
if ! as flock "$STATE/git.lock" git -c user.name="Readout (home)" -c user.email=readout@home.invalid \
       merge --quiet --no-edit -X ours origin/main; then
  as git merge --abort 2>/dev/null || true
  echo "Couldn't bring the update in (a job may be writing a file it changes); trying again next hour"; exit 0
fi
new=$(as git rev-parse HEAD)
changed() { as git diff --name-only "$old" "$new" -- "$@" | grep -q .; }

if changed requirements.txt requirements-notify.txt; then
  as "$VENV/bin/pip" install --quiet --disable-pip-version-check --require-hashes -r requirements.txt -r requirements-notify.txt
fi
if changed .github/workflows; then                     # a job's schedule changed
  while read -r line; do
    case "$line" in
      -*) systemctl disable --now "${line#-}" 2>/dev/null || true ;;
    esac
  done < <(python3 "$LIB/units.py" "$APP" "$UNITS" --base "$BASE" --etc "$ETC" --lib "$LIB" --user "$RUSER" --port "$PORT" --timers-only)
  systemctl daemon-reload
  for t in "$UNITS"/readout-*.timer; do systemctl enable --now "$(basename "$t")" >/dev/null 2>&1 || true; done
fi
if changed home/serve.py home/run.py home/jobs.py; then systemctl try-restart readout-web.service; fi
if changed pipeline/overrides.py config; then         # what the app can change: rebuild its list, as the workflow does
  systemctl start --no-block readout-now@settings.service
fi
echo "Updated to $(as git log -1 --format='%h %s' origin/main)"
