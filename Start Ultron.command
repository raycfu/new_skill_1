#!/usr/bin/env bash
# Double-click me to start Ultron. Close this window or right-click the face > Quit to stop.
cd "$(dirname "$0")"
mkdir -p data
cd face && exec node_modules/.bin/electron .
