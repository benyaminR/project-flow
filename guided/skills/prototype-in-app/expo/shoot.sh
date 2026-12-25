#!/bin/sh
# Photographs one direction in one data state, without the switcher.
# Usage: sh shoot.sh <simulator udid> <port> <variant> <state> <out.png> [seconds to wait]
# A variant can name its theme: budget:plum
set -e
[ $# -ge 5 ] || { echo 'usage: sh shoot.sh <udid> <port> <variant> <state> <out.png> [seconds]' >&2; exit 2; }
xcrun simctl openurl "$1" "exp://127.0.0.1:$2/--/?variant=$3&state=$4&bar=0"
sleep "${6:-3}"
xcrun simctl io "$1" screenshot "$5" 2>/dev/null
echo "$5"
