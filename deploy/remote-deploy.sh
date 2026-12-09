#!/usr/bin/env bash
# Runs ON THE SERVER for each deploy (sent by .github/workflows/deploy.yml).
# Puts the new files in ~/law-reviewer/app and restarts the site. Settings (.env) stay.
set -euo pipefail
BASE="$HOME/law-reviewer"
mkdir -p "$BASE"
cd "$BASE"

# ── Not during a quiz: wait while students are taking one (up to 60 minutes) ──
if [ -f /etc/systemd/system/law-reviewer.service ] && [ -f .env ]; then
  CHECK_PORT=$(grep '^PORT=' .env | cut -d= -f2 || true)
  for i in $(seq 1 30); do
    R=$(curl -fsS --max-time 10 "http://127.0.0.1:${CHECK_PORT:-3200}/deploy-check" 2>/dev/null || true)
    if echo "$R" | grep -q '"busy":true'; then
      echo "Students are taking a quiz right now; waiting 2 minutes before updating ($i of 30)…"
      sleep 120
      continue
    fi
    break
  done
  if echo "${R:-}" | grep -q '"busy":true'; then
    echo "A quiz was still running after 60 minutes. Nothing was changed; re-run this deploy later."
    rm -f /tmp/law-reviewer-app.tgz
    exit 1
  fi
fi

rm -rf app.new && mkdir app.new
tar xzf /tmp/law-reviewer-app.tgz -C app.new && rm -f /tmp/law-reviewer-app.tgz
rm -rf app.old
if [ -d app ]; then mv app app.old; fi
mv app.new app
if [ -f .env ]; then ln -sf ../.env app/.env; fi

if [ ! -f /etc/systemd/system/law-reviewer.service ]; then
  echo "Files copied to $BASE/app. First time on this server: log in and run"
  echo "  bash ~/law-reviewer/app/deploy/setup-shared.sh"
  exit 0
fi

export PATH="$BASE/node/bin:$PATH"
PORT=$(grep '^PORT=' .env | cut -d= -f2)
cd app
if [ -d ../app.old/node_modules ] && cmp -s package-lock.json ../app.old/package-lock.json; then
  mv ../app.old/node_modules node_modules
else
  npm ci --omit=dev --omit=optional --no-audit --no-fund
fi
sudo systemctl restart law-reviewer
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then echo "Site is up."; exit 0; fi
  sleep 2
done
echo "The new version did not start. Last log lines:"
sudo journalctl -u law-reviewer -n 40 --no-pager || true
if [ -d "$BASE/app.old" ]; then
  echo "Going back to the previous version…"
  cd "$BASE" && rm -rf app.failed && mv app app.failed && mv app.old app
  [ -d app/node_modules ] || (cd app && npm ci --omit=dev --omit=optional --no-audit --no-fund)
  sudo systemctl restart law-reviewer
  echo "Previous version restored. The failed one is in ~/law-reviewer/app.failed"
fi
exit 1
