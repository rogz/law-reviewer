#!/usr/bin/env bash
# One-time set-up of Law Reviewer on the server that already runs Exam Wizard and abnjworks.com behind nginx.
#   - Runs as its own background service (law-reviewer) on a free local port, with its own Node.js copy.
#     Exam Wizard and the other sites are not touched.
#   - Database: its own PostgreSQL database on Neon (a new project, or a new database in your Neon project).
#   - nginx gets one new file for the web address in deploy/site-domain (review.abnjworks.com).
#   - HTTPS from Let's Encrypt (certbot), once the web address points to this server.
# Run it ON THE SERVER after the first GitHub deploy copied the files:
#     bash ~/law-reviewer/app/deploy/setup-shared.sh
# Safe to run again (e.g. to turn on HTTPS later): finished steps are skipped.
set -euo pipefail
BASE="$HOME/law-reviewer"
APP="$BASE/app"
NODE_DIR="$BASE/node"
NODE_VERSION="22.23.4"
ME="$(id -un)"
SERVICE=/etc/systemd/system/law-reviewer.service
SITE=/etc/nginx/sites-available/law-reviewer
say() { printf '\n\033[1;31m== %s\033[0m\n' "$*"; }
ask_yes() { local a; read -rp "$1 (y/n) " a </dev/tty; [ "$a" = "y" ] || [ "$a" = "Y" ]; }

[ -f "$APP/server.js" ] || { echo "The site files are not here yet. Run the GitHub deploy first (Actions → Test and deploy → Run workflow)."; exit 1; }
command -v nginx >/dev/null 2>&1 || { echo "nginx is not installed on this server."; exit 1; }

# 1. Node.js for Law Reviewer only (inside ~/law-reviewer/node; the server's own Node.js is not changed)
if [ ! -x "$NODE_DIR/bin/node" ]; then
  if [ -x "$HOME/exam-wizard/node/bin/node" ]; then
    say "Using a copy of Exam Wizard's Node.js"
    cp -r "$HOME/exam-wizard/node" "$NODE_DIR"
  else
    say "Downloading Node.js $NODE_VERSION"
    case "$(uname -m)" in x86_64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) echo "Unsupported processor: $(uname -m)"; exit 1 ;; esac
    tmp=$(mktemp -d)
    curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-$arch.tar.xz" | tar xJ -C "$tmp"
    rm -rf "$NODE_DIR" && mv "$tmp/node-v$NODE_VERSION-linux-$arch" "$NODE_DIR" && rm -rf "$tmp"
  fi
fi
export PATH="$NODE_DIR/bin:$PATH"

# 2. Settings (.env), kept outside the code folder so deploys don't touch it. Nothing secret is shown on screen.
if [ ! -f "$BASE/.env" ]; then
  say "Site settings"
  port=3200
  while ss -ltn 2>/dev/null | grep -q ":$port "; do port=$((port + 1)); done
  DOMAIN=$(tr -d ' \r\n' < "$APP/deploy/site-domain")
  echo "Web address: $DOMAIN (from deploy/site-domain)"
  read -rp "Your admin (quiz master) email: " ADMIN_EMAIL </dev/tty
  echo "Choose the admin password (at least 8 characters; not shown):"
  read -rs ADMIN_PASSWORD </dev/tty; echo
  echo "Paste the Neon connection string for the LAW REVIEWER database (not Exam Wizard's). It starts with postgresql:// and is not shown:"
  read -rs DATABASE_URL </dev/tty; echo
  case "$DATABASE_URL" in postgres://*|postgresql://*) ;; *) echo "That doesn't look like a connection string. Run this again."; exit 1 ;; esac
  echo "Paste your Google Gemini API key (aistudio.google.com/apikey), or press Enter to add it later:"
  read -rs GEMINI_API_KEY </dev/tty; echo
  echo "Paste your NVIDIA API key (build.nvidia.com), or press Enter to skip:"
  read -rs NVIDIA_API_KEY </dev/tty; echo
  echo "Paste your Groq API key (console.groq.com/keys), or press Enter to skip:"
  read -rs GROQ_API_KEY </dev/tty; echo
  echo "Paste your OpenRouter API key (openrouter.ai/keys), or press Enter to skip:"
  read -rs OPENROUTER_API_KEY </dev/tty; echo
  ( umask 077; cat > "$BASE/.env" <<EOF
DOMAIN=$DOMAIN
PORT=$port
HOST=127.0.0.1
DATABASE_URL=$DATABASE_URL
ADMIN_EMAIL=$ADMIN_EMAIL
ADMIN_PASSWORD=$ADMIN_PASSWORD
SITE_NAME=Law Reviewer
TIME_ZONE=Asia/Manila
NODE_ENV=production
GEMINI_API_KEY=$GEMINI_API_KEY
NVIDIA_API_KEY=$NVIDIA_API_KEY
GROQ_API_KEY=$GROQ_API_KEY
OPENROUTER_API_KEY=$OPENROUTER_API_KEY
EOF
  )
  unset DATABASE_URL ADMIN_PASSWORD GEMINI_API_KEY NVIDIA_API_KEY GROQ_API_KEY OPENROUTER_API_KEY
  echo "Saved to $BASE/.env (only you can read it). Law Reviewer will use local port $port."
  echo "To add or change an AI key later: nano ~/law-reviewer/.env, then: sudo systemctl restart law-reviewer"
fi
envget() { grep "^$1=" "$BASE/.env" | head -1 | cut -d= -f2-; }
DOMAIN=$(envget DOMAIN); PORT=$(envget PORT); ADMIN_EMAIL=$(envget ADMIN_EMAIL)

# 3. Libraries
say "Installing Law Reviewer's libraries"
cd "$APP"
npm ci --omit=dev --omit=optional --no-audit --no-fund

# 4. Background service: starts on boot, restarts if it stops, limited memory so the other sites are safe
if [ ! -f "$SERVICE" ]; then
  say "Creating the law-reviewer service"
  sudo tee "$SERVICE" >/dev/null <<EOF
[Unit]
Description=Law Reviewer
After=network-online.target
Wants=network-online.target

[Service]
User=$ME
WorkingDirectory=$APP
EnvironmentFile=$BASE/.env
ExecStart=$NODE_DIR/bin/node --max-old-space-size=192 server.js
Restart=always
RestartSec=3
MemoryHigh=250M
MemoryMax=320M

[Install]
WantedBy=multi-user.target
EOF
  sudo systemctl daemon-reload
  sudo systemctl enable law-reviewer >/dev/null 2>&1
fi
ln -sf ../.env "$APP/.env"
sudo systemctl restart law-reviewer
for i in $(seq 1 30); do curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1 && ok=1 && break; sleep 2; done
[ "${ok:-0}" = 1 ] || { echo "Law Reviewer did not start. Last log lines:"; sudo journalctl -u law-reviewer -n 40 --no-pager; exit 1; }
echo "Law Reviewer is running on local port $PORT."

# 5. nginx: one new file for the web address (other sites untouched)
if [ ! -f "$SITE" ]; then
  say "Adding $DOMAIN to nginx"
  sudo tee "$SITE" >/dev/null <<EOF
# Law Reviewer ($DOMAIN) → local port $PORT. Added by law-reviewer/deploy/setup-shared.sh
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;
    client_max_body_size 12m;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 180s;
    }
}
EOF
  sudo ln -sf "$SITE" /etc/nginx/sites-enabled/law-reviewer
  if ! sudo nginx -t 2>/tmp/nginx-test.txt; then
    sudo rm -f /etc/nginx/sites-enabled/law-reviewer "$SITE"
    echo "nginx did not accept the new file, so it was removed again (other sites are unchanged):"; cat /tmp/nginx-test.txt; exit 1
  fi
  sudo systemctl reload nginx
  echo "nginx now forwards $DOMAIN to Law Reviewer."
fi

# 6. HTTPS, once the web address points to this server
IP=$(curl -fsS -m 5 https://checkip.amazonaws.com 2>/dev/null || true)
DNS_IP=$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk 'NR==1 {print $1}' || true)
if sudo grep -q "listen 443" "$SITE" 2>/dev/null; then
  echo "HTTPS is already on."
elif [ -n "$IP" ] && [ "$DNS_IP" = "$IP" ]; then
  say "Turning on HTTPS for $DOMAIN"
  if ! command -v certbot >/dev/null 2>&1; then
    if ask_yes "certbot is needed. Install it now (sudo apt-get install certbot python3-certbot-nginx)?"; then
      sudo apt-get update -qq && sudo apt-get install -y -qq certbot python3-certbot-nginx
    else
      echo "Skipped. Run this script again when you're ready."; exit 0
    fi
  fi
  sudo certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$ADMIN_EMAIL" --redirect
else
  say "Almost done"
  echo "Point $DOMAIN to this server with a DNS \"A\" record → ${IP:-the public IP of this server}"
  echo "(right now it points to: ${DNS_IP:-nothing}). Then run this script again to turn on HTTPS."
  exit 0
fi

say "Done. Open https://$DOMAIN and sign in with $ADMIN_EMAIL"
