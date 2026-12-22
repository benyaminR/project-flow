#!/bin/sh
# PROTOTYPE, throwaway. Builds the three double-clickable apps into apps/. Needs Xcode and Node 22+.
set -e
cd "$(dirname "$0")"; rm -rf apps; mkdir apps
bundle() { # name, id, extra plist
  mkdir -p "apps/$1.app/Contents/MacOS" "apps/$1.app/Contents/Resources"
  cp helper.mjs page.html "apps/$1.app/Contents/Resources/"
  cat > "apps/$1.app/Contents/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleName</key><string>$1</string><key>CFBundleIdentifier</key><string>prototype.runview.$2</string>
<key>CFBundleExecutable</key><string>run</string><key>CFBundlePackageType</key><string>APPL</string><key>LSMinimumSystemVersion</key><string>26.0</string>
<key>NSHighResolutionCapable</key><true/><key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>$3</dict></plist>
P
}
bundle "1 Native" native
bundle "2 Web in a tab" webtab "<key>LSUIElement</key><true/>"
bundle "3 Web in a window" webwindow
swiftc -O -parse-as-library -swift-version 5 -target arm64-apple-macosx26.0 Native.swift -o "apps/1 Native.app/Contents/MacOS/run"
swiftc -O -parse-as-library -swift-version 5 -target arm64-apple-macosx26.0 WebWindow.swift -o "apps/3 Web in a window.app/Contents/MacOS/run"
cat > "apps/2 Web in a tab.app/Contents/MacOS/run" <<'R'
#!/bin/zsh
here=${0:A:h}/../Resources/helper.mjs
nohup /bin/zsh -ilc 'exec node "$0" --open' "$here" >/dev/null 2>&1 &
R
chmod +x "apps/2 Web in a tab.app/Contents/MacOS/run"
for a in apps/*.app; do codesign --force -s - "$a"; done
echo "Built. Double-click the apps in $(pwd)/apps"
