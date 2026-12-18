#!/bin/bash
# Double-click this file on your Mac to open Life OS.
# It pulls the latest version, installs anything new, builds, and opens the app window.

set -e
cd "$(dirname "$0")"

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if [ -d .git ] || [ -f .git ]; then
  if git remote get-url origin >/dev/null 2>&1; then
    echo "Checking for updates..."
    git pull --ff-only || echo "Could not update now. Starting the current version."
  fi
fi

if [ ! -d node_modules ]; then
  echo "Installing app files (first run only)..."
  npm install --no-audit --no-fund
fi

if [ ! -d desktop/node_modules ]; then
  echo "Installing desktop files (first run only)..."
  npm --prefix desktop install --no-audit --no-fund
fi

cd desktop
npm start
