#!/bin/bash
# Double-click this file on a Mac to start StageTrellis.
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  Node.js is not installed yet."
  echo "  Opening the download page. Install the version marked LTS,"
  echo "  then double-click this file again."
  echo ""
  open "https://nodejs.org"
  read -r -p "  Press Return to close this window. "
  exit 1
fi

if [ ! -d "node_modules/atem-connection" ]; then
  echo ""
  echo "  First-time setup: downloading the ATEM library. This takes about a minute..."
  echo ""
  if ! npm install --omit=dev --no-audit --no-fund; then
    echo ""
    echo "  Setup did not finish. Check your internet connection and try again."
    echo ""
    read -r -p "  Press Return to close this window. "
    exit 1
  fi
fi

if npm start; then
  # Quit was pressed (or the program ended normally): close this Terminal window too.
  (sleep 0.5; osascript -e 'tell application "Terminal" to close (every window whose name contains "StageTrellis")' >/dev/null 2>&1) &
  exit 0
fi

echo ""
echo "  StageTrellis stopped unexpectedly. The message above says why."
read -r -p "  Press Return to close this window. "
