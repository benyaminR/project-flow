#!/bin/sh
# Builds the project-flow app from this clone, signs it with the developer's own certificate,
# replaces it in /Applications and reopens it. Without a certificate it still builds, with a warning.
# The app runs the helper from this clone, so the clone must stay where it is. With it, the video
# command the tester uses for the pull request's copies is built into build/, where runs find it.
set -e
here=$(cd "$(dirname "$0")" && pwd)
clone=$(dirname "$here")
id=dev.project-flow.app
app="$here/build/project-flow.app"
installed=/Applications/project-flow.app

rm -rf "$here/build"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cat > "$app/Contents/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleName</key><string>project-flow</string><key>CFBundleIdentifier</key><string>$id</string>
<key>CFBundleExecutable</key><string>project-flow</string><key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.0.0</string><key>LSMinimumSystemVersion</key><string>26.0</string>
<key>NSHighResolutionCapable</key><true/></dict></plist>
P
printf '%s\n' "$clone" > "$app/Contents/Resources/clone-path"
# AVKit is named, as `import AVKit` alone doesn't link it, and the app then crashes at its first video.
swiftc -O -parse-as-library -swift-version 5 -target "$(uname -m)-apple-macosx26.0" -framework AVKit "$here"/*.swift -o "$app/Contents/MacOS/project-flow"
swiftc -O -swift-version 5 -target "$(uname -m)-apple-macosx26.0" "$here/video/main.swift" -o "$here/build/project-flow-video"

# The first valid code-signing certificate; a revoked one is left out.
identity=$(security find-identity -v -p codesigning 2>/dev/null | grep -v CSSMERR | awk '/"(Apple Development|Developer ID Application|Mac Developer)/ { print $2; exit }')
if [ -n "$identity" ]; then
  codesign --force --sign "$identity" "$app"
else
  echo "warning: no code-signing certificate found, so the app is signed for this Mac only." >&2
  echo "warning: macOS may ask for its permissions again after every install." >&2
  codesign --force --sign - "$app"
fi

if osascript -e "application id \"$id\" is running" 2>/dev/null | grep -q true; then
  osascript -e "tell application id \"$id\" to quit"
  while osascript -e "application id \"$id\" is running" 2>/dev/null | grep -q true; do sleep 0.2; done
fi
rm -rf "$installed"
ditto "$app" "$installed"
open "$installed"
echo "Installed $installed"
