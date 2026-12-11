# Snapkit for macOS (native)

The native Swift version of Snapkit's Mac app, built next to the Electron app until it can replace
it. Plan: [docs/native-mac-plan.md](../docs/native-mac-plan.md). Testing: [docs/native-mac-testing.md](../docs/native-mac-testing.md).

Status: Phase 1 (MVP). Menu bar, capture hotkey, capture mode on every display, selection with
handles and arrow-key nudging, Pencil / Arrow / Rectangle / Text, colours and stroke widths, undo /
redo, copy (exact PNG bytes) and save (naming rule and numbering), quick area capture. It reads the
same `settings.json` as the Electron app.

## Build and run

Needs Swift 5.10+ (the Command Line Tools are enough; Xcode works too).

```bash
mac/scripts/build-app.sh            # mac/build/Snapkit Dev.app (debug, test hooks on)
open "mac/build/Snapkit Dev.app"
```

`Snapkit Dev` has its own bundle id (`com.charios.snapkit.dev`) and data folder
(`~/Library/Application Support/Snapkit Dev`), so it never touches the installed Snapkit's files. The
first launch copies the real `settings.json` so it behaves like your Snapkit. It needs its own Screen
Recording permission. If the Electron Snapkit is running, both react to the same hotkeys: quit one, or
give the dev build another hotkey in its settings.json.

`mac/scripts/build-app.sh release` builds `Snapkit.app` (`com.charios.snapkit`, universal) for later
releases; don't run it next to the Electron app, it uses the same data folder.

## Test

```bash
cd mac && swift test                 # unit tests on SnapkitCore (ports of the vitest cases)
node mac/e2e/run.mjs [suite …]        # flows in test mode (all suites by default)
node mac/e2e/run.mjs ocr:copy         # one case of a suite (--list shows them, --no-build skips the build)
node mac/scripts/parity-coverage.mjs  # every Electron e2e check mapped (docs/native-mac-testing.md §2)
node mac/e2e/scene.mjs fixtures/scenes <out> --compare <electron-out>   # screenshots vs Electron
```

The flow checks run the debug app with a fixed test screen (`-SnapkitTestScreen`), an isolated
profile (`-SnapkitProfile`) and a private pasteboard (`-SnapkitTestPasteboard`), driven by
`snapkitctl` (see `Sources/Snapkit/TestHook.swift`). Capture mode really opens on screen while they run.
No Screen Recording permission is needed for either.

## Layout

| Path | What |
|---|---|
| `Sources/SnapkitCore` | Logic without UI: settings model and merge rules, feature registry, hotkey parsing, file naming, toolbar layout, annotation model, last area |
| `Sources/Snapkit` | The app: menu bar, hotkeys, capture windows (`OverlayPool`), capture mode (`OverlayView`), screen grabbing, output |
| `Tests/SnapkitCoreTests` | Unit tests (Swift Testing) |
| `Sources/snapkitctl` | Sends test commands to a running debug build |
| `e2e/run.mjs` | Flow checks |

Shared with the Electron app: `fixtures/default-settings.json` and `fixtures/features.json` (written by
`npm run fixtures`). `scripts/sync-fixtures.sh` (run by `build-app.sh`) generates the native defaults from
the first; the unit tests fail if either file and the Swift side differ.

The toolbar icons are Lucide's (ISC licence), drawn from the same SVG paths the Electron app uses.

## Credits

Sparkle (MIT), UPNG.js (MIT), Lucide (ISC) and Snapzy (BSD-3-Clause, ideas): see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Updates (Sparkle)

Release builds update through [Sparkle 2](https://sparkle-project.org). A build gets Sparkle when
`scripts/sparkle.env` (or the environment) has both `SPARKLE_PUBLIC_KEY` and `SPARKLE_FEED_URL`;
otherwise it keeps the GitHub-releases check (notify and download). Debug builds have neither.

One-time setup (done 2026-11-08; the private key never goes in the repo):

1. Sparkle's `bin/generate_keys` (from `Sparkle-<version>.tar.xz` on its GitHub releases) made the
   key pair: the private key is in your login Keychain, the public key is in `scripts/sparkle.env`.
2. Recommended: an offline backup (`bin/generate_keys -x private-key.txt`, copy the line into a
   password manager, delete the file). Losing the key means installed copies can't update any more.
3. Later, when releases run in CI: the same line as the GitHub Actions secret `SPARKLE_PRIVATE_KEY`.
4. Release work: decide where `appcast.xml` and the zips live and set `SPARKLE_FEED_URL`.

Per release: `scripts/build-app.sh release`, then
`scripts/sparkle-release.sh build/Snapkit.app <out> <download-base-url>` writes the signed zip and
`appcast.xml`. It signs with the Keychain key on this Mac (macOS may ask to allow access), or with
`SPARKLE_PRIVATE_KEY` when that's set (CI). `node mac/e2e/sparkle-update.mjs` tests the whole path with a throwaway key:
an older build finds, downloads, verifies and installs a newer one, and refuses one signed with another key.

The app is signed with the hardened runtime plus `com.apple.security.cs.disable-library-validation`
(`Snapkit.entitlements`): ad-hoc and self-signed builds have no Apple team, and without it the app
can't load its own Sparkle.framework.

## Signing

`scripts/build-app.sh` signs with the self-signed certificate "Snapkit Self-Signed" when the login
Keychain has it (made in Keychain Access → Certificate Assistant, type Code Signing), else ad-hoc. The
certificate keeps the app's identity the same across builds, so macOS keeps its Screen Recording
permission. `codesign` needs access to the certificate's private key without asking: add
`/usr/bin/codesign` under the key's Access Control in Keychain Access. The certificate made on
2026-11-08 expires 2027-11-07; renewing it means a new identity (one more Screen Recording grant).
