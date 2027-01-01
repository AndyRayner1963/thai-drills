#!/bin/bash
# Thai Drills on the Mac: set-up for the sync that feeds Helm.  Safe to run again.
#   1. clones the private data repository into ~/thai-drills-data, if it is not there
#   2. runs the sync once and shows what it wrote
#   3. installs a launch agent that runs mac/drillsync.py every 15 minutes and at login
# Needs git signed in to GitHub on this Mac (the gh sign-in the other repositories already use).
APP="$(cd "$(dirname "$0")/.." && pwd)"
DATA="$HOME/thai-drills-data"
LABEL="com.andyrayner.thai-drills-sync"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/thai-drills-sync.log"
OUT="$HOME/Library/Application Support/Thai Drills"
OWNER="$(git -C "$APP" remote get-url origin | sed -E 's#.*github\.com[:/]([^/]+)/.*#\1#')"
[ -n "$OWNER" ] || { echo "FAILED: could not read the GitHub owner from $APP"; exit 2; }

echo "-- 1 data repository"
if [ ! -d "$DATA/.git" ]; then
  [ -e "$DATA" ] && { echo "FAILED: $DATA exists but is not a clone"; exit 2; }
  GIT_TERMINAL_PROMPT=0 git clone --quiet "https://github.com/$OWNER/thai-drills-data.git" "$DATA" || { echo "FAILED: could not clone the data repository"; exit 2; }
fi
echo "$DATA at $(git -C "$DATA" rev-parse --short HEAD)"

echo "-- 2 first sync, run here"
mkdir -p "$OUT"
/usr/bin/python3 "$APP/mac/drillsync.py"; echo "drillsync exit $?"
ls -l "$OUT" | sed 's/^/   /'
/usr/bin/python3 - "$OUT/drills.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
for k in ("sentences", "last 14 days", "pulled"): print("   %s: %s" % (k, d.get(k)))
PY
echo "-- 3 launch agent (its own first run follows at once, in the background)"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs" "$OUT"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/usr/bin/python3</string><string>$APP/mac/drillsync.py</string></array>
  <key>StartInterval</key><integer>900</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PLIST
plutil -lint "$PLIST" || exit 2
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
launchctl bootstrap "gui/$(id -u)" "$PLIST" || { echo "FAILED: launchctl would not load the agent"; exit 2; }
launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | grep -E "state =|run interval|last exit code" | sed 's/^[[:space:]]*/   /'

echo "SETUP DONE"
