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

if [ ! -d node_modules ] || [ package.json -nt node_modules ] || [ package-lock.json -nt node_modules ]; then
  echo "Installing app files..."
  npm install --no-audit --no-fund
fi

if [ ! -d desktop/node_modules ] || [ desktop/package.json -nt desktop/node_modules ] || [ desktop/package-lock.json -nt desktop/node_modules ]; then
  echo "Installing desktop files..."
  npm --prefix desktop install --no-audit --no-fund
fi

cd desktop
npm start
