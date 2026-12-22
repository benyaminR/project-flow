#!/bin/sh
# PROTOTYPE, throwaway. Builds apps/Around the run view.app and opens it. Needs Xcode and Node 22+.
set -e
cd "$(dirname "$0")"; A="apps/Around the run view.app"; rm -rf apps; mkdir -p "$A/Contents/MacOS" "$A/Contents/Resources"
cp ../native-or-web/helper.mjs "$A/Contents/Resources/"
cat > "$A/Contents/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleName</key><string>Around the run view</string><key>CFBundleIdentifier</key><string>prototype.aroundrunview</string>
<key>CFBundleExecutable</key><string>run</string><key>CFBundlePackageType</key><string>APPL</string><key>LSMinimumSystemVersion</key><string>26.0</string><key>NSHighResolutionCapable</key><true/></dict></plist>
P
swiftc -O -parse-as-library -swift-version 5 -target arm64-apple-macosx26.0 RunView.swift App.swift -o "$A/Contents/MacOS/run"
codesign --force -s - "$A"
echo "Built: $(pwd)/$A"
[ "$1" = "--no-open" ] || open "$A"
