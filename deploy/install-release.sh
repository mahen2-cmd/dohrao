#!/usr/bin/env bash
# Run on the server by deploy.ps1, as root: put the unpacked code in the folder $1 in place and
# restart Recall. The database is backed up first; /var/lib/recall is not changed otherwise.
set -euo pipefail

release="$1"
app=/opt/recall
data=/var/lib/recall
trap 'rm -rf "$release"' EXIT

if [[ $EUID -ne 0 ]]; then
  echo "Deploy as root, for example root@203.0.113.10." >&2
  exit 1
fi
if [[ ! -d "$app" || ! -d "$data" ]] || ! command -v rsync >/dev/null; then
  echo "This server is not set up for Recall yet. Run setup.sh on it first (deploy/RUNBOOK.md, step 3)." >&2
  exit 1
fi

if [[ -e "$data/recall.db" ]]; then
  echo "== Backing up the database"
  copy="$data/backups/before-deploy-$(date +%Y-%m-%d-%H%M%S).db"
  # As the recall user, so no file is left that the app cannot open.
  runuser -u recall -- mkdir -p "$data/backups"
  runuser -u recall -- node --no-warnings -e '
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA busy_timeout = 10000");
    db.prepare("VACUUM INTO ?").run(process.argv[2]);
    db.close();' "$data/recall.db" "$copy"
  echo "$copy"
  # Keep the newest five of these; the daily backups are separate.
  ls -1 "$data"/backups/before-deploy-*.db | sort -r | tail -n +6 | xargs -r rm -f --
fi

echo "== Copying the code"
# As in deploy.sh: --delete removes files from /opt/recall only, and what is excluded is
# neither copied nor deleted, so .tts/ (voices installed on the server) is kept.
rsync -rlpt --delete --chmod=D755,F644 \
  --exclude='/data/' \
  --exclude='/decks/' \
  --exclude='.git' \
  --exclude='*.pdf' \
  --exclude='/.claude/' \
  --exclude='/.superpowers/' \
  --exclude='/.impeccable/' \
  --exclude='/.tts/' \
  --exclude='node_modules' \
  --exclude='new_cards_*.csv' \
  --exclude='potential_words*' \
  "$release/" "$app/"

echo "== Installing packages"
cd "$app"
npm ci --omit=dev

echo "== Restarting"
systemctl restart recall
sleep 3
if ! systemctl is-active recall; then
  journalctl -u recall -n 30 --no-pager >&2
  exit 1
fi
