# PROTOTYPE: native or web?

**Verdict: native.**

Throwaway. Answers "Native or web: which one feels right?" (issue 47): the run view picked in issue 46, once in SwiftUI and once as a web page. All content is made up.

Run `./build.sh` (needs Xcode and Node 22+), then double-click in `apps/`:

1. **1 Native**: SwiftUI (`Native.swift`)
2. **2 Web in a tab**: `page.html`, opened in the default browser
3. **3 Web in a window**: the same page in a WebKit window (`WebWindow.swift`), so that disliking tabs doesn't count against web

All use the same Node process, `helper.mjs`: same runs, wording and graph layout. The bar at the bottom belongs to the prototype.
