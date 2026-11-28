# Building Inkwell

Inkwell is a Tauri 2 application: a Svelte 5 + TypeScript frontend built by Vite
and wrapped by a Rust shell. The same code base ships to Windows desktop and
Android tablets.

| Fact | Value |
| --- | --- |
| Product name | `inkwell` (executable `inkwell.exe` on Windows) |
| Version | `0.1.0` (`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`) |
| Identifier | `com.inkwell.app` |
| Windows target | x64, WebView2 |
| Android | `minSdk 24`, `compileSdk`/`targetSdk` 37 |
| Tauri CLI | 2.x (`@tauri-apps/cli` in `devDependencies`) |
| Package manager | Yarn 1 (classic). Never use npm or pnpm for project commands. |

## Common prerequisites

- Node.js 20.19+ or 22.12+ (an active LTS release).
- Yarn 1 classic. If it is missing: `npm install --global yarn`.
- Rust stable via [rustup](https://rustup.rs).
- Network access for the first Tauri build: the CLI downloads the bundling
  tools (WiX, NSIS) on demand.
- Install dependencies once per clone:

  ```sh
  yarn
  ```

Run these checks before any release build:

```sh
yarn run check   # svelte-check + svelte-kit sync
yarn build       # frontend production build into ./build
```

`yarn run check` is used because Yarn 1 reserves `yarn check` for its own
lockfile integrity command.

---

## Windows desktop

### Prerequisites

1. Rust with the MSVC toolchain:

   ```sh
   rustup default stable-x86_64-pc-windows-msvc
   ```

2. Visual Studio Build Tools (or Visual Studio) with the **Desktop development
   with C++** workload, including the Windows 10/11 SDK and MSVC linker. Tauri
   needs `link.exe`; installing plain Rust without the C++ tools is not enough.

3. WebView2 Runtime. Windows 11 and up-to-date Windows 10 already have it.
   Older machines can install the Evergreen bootstrapper from Microsoft.

4. Optional: an Authenticode code-signing certificate if you want installers
   that do not trigger SmartScreen warnings.

Quick sanity check:

```powershell
rustc --version
cargo --version
node --version
yarn --version
```

### Run in development

```sh
yarn tauri dev
```

This starts `yarn dev` on `http://localhost:1420` (Vite is configured with
`strictPort`, so free port 1420 first), compiles the Rust shell in debug mode,
and opens the app. Frontend edits hot-reload; Rust edits rebuild and restart.

### Release build (installers)

```sh
yarn tauri build
```

`tauri build` runs `yarn build` through `beforeBuildCommand`, compiles the Rust
shell in release mode (LTO + `strip`, so the first build takes several
minutes), and then bundles installers according to
`src-tauri/tauri.conf.json` (`"targets": "all"`).

On Windows that produces both installer formats plus the raw executable:

| Artifact | Path |
| --- | --- |
| Standalone executable | `src-tauri\target\release\inkwell.exe` |
| MSI installer (WiX) | `src-tauri\target\release\bundle\msi\inkwell_0.1.0_x64_en-US.msi` |
| NSIS installer | `src-tauri\target\release\bundle\nsis\inkwell_0.1.0_x64-setup.exe` |

The locale suffix in the MSI filename (`en-US`) can differ if you change the
WiX languages. The NSIS setup is the smaller, faster installer and is the usual
choice for direct distribution; the MSI is convenient for managed/enterprise
installs.

Build only one installer type:

```sh
yarn tauri build --bundles nsis
yarn tauri build --bundles msi
```

### Standalone `.exe` (portable build)

To get just the executable with no installer packaging:

```sh
yarn tauri build --no-bundle
```

The result is `src-tauri\target\release\inkwell.exe`. Copy that single file to
any folder (USB stick, network share) and run it. All frontend assets are
embedded in the binary, so no `build` folder or DLLs need to travel with it.

The same `inkwell.exe` is also produced by a normal `yarn tauri build`, so you
can run a full build once and distribute either the installers or the portable
exe.

Portable-build caveats:

- The WebView2 Runtime must be installed (it is part of Windows 11 and current
  Windows 10; otherwise install Microsoft's Evergreen runtime).
- There is no Start Menu shortcut, file association, or uninstaller. Deleting
  the exe removes the app.
- The portable exe is built unsigned unless you configure signing, so
  SmartScreen may warn on other machines.

### Windows code signing (optional)

No signing identity is configured in this repository, so installers and the exe
are unsigned. To sign, configure `bundle.windows` in `tauri.conf.json`
(`certificateThumbprint`, `timestampUrl`, or a `signCommand`) or sign the
artifacts manually with `signtool`, for example:

```powershell
signtool sign /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 /a `
  "src-tauri\target\release\bundle\nsis\inkwell_0.1.0_x64-setup.exe"
```

See the Tauri Windows signing guide for the config-file form. Pass `--no-sign`
to `yarn tauri build` if signing is configured but you want an unsigned local
build.

---

## Android

### Prerequisites

- Android Studio (recommended, includes the SDK manager, `adb`, and a JDK), or
  the Android command-line tools.
- SDK components:
  - Android SDK Platform 37.0 (the `sdkmanager` package is
    `platforms;android-37.0`; there is no `platforms;android-37` package)
  - Build-Tools 37.0.0
  - NDK r27 (`27.x`)
  - Platform Tools (`adb`)
- JDK 17+ (the JBR bundled with Android Studio works).
- Environment variables:

  ```powershell
  $env:JAVA_HOME    = "C:\Program Files\Android\Android Studio\jbr"
  $env:ANDROID_HOME = "C:\Android\Sdk"
  $env:NDK_HOME     = "$env:ANDROID_HOME\ndk\27.2.12479018"   # adjust to the installed r27 folder
  $env:Path        += ";$env:ANDROID_HOME\platform-tools;$env:ANDROID_HOME\cmdline-tools\latest\bin"
  ```

  Set these permanently through **System Properties → Environment Variables**
  so terminal restarts keep them. `JAVA_HOME` must point at a JDK 17 or newer.

- Rust Android targets. The Tauri CLI installs missing targets on demand, but
  you can add them up front:

  ```sh
  rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
  ```

- **Windows only:** enable **Developer Mode** (Settings → System → For
  developers). Tauri links the compiled Rust library into the Gradle project
  with a symbolic link, which Windows only allows in Developer Mode.

### Android project setup

The initialized Android project is already committed in
`src-tauri/gen/android`, so a fresh clone does not need `init`. If the folder is
missing (or you changed the app identifier and want to regenerate it):

```sh
yarn tauri android init
```

`init` rewrites `src-tauri/gen/android`. Commit intentional changes to that
folder; keep `local.properties`, `keystore.properties`, and built outputs out of
git (they are already ignored).

Ensure Gradle can find the SDK, either through `ANDROID_HOME` or
`src-tauri/gen/android/local.properties`:

```properties
sdk.dir=C\:\\Android\\Sdk
```

### Run on a tablet or emulator

1. Enable **USB debugging** on the tablet (Developer options), connect it, and
   confirm it is visible:

   ```sh
   adb devices
   ```

2. Start the dev build on the connected device:

   ```sh
   yarn tauri android dev
   ```

   The CLI builds the debug APK, installs it, and launches it. Vite runs on port
   1420; frontend edits hot-reload on the device.

To build an installable debug APK without launching it:

```sh
yarn tauri android build --debug --apk
```

| Artifact | Path |
| --- | --- |
| Universal debug APK | `src-tauri\gen\android\app\build\outputs\apk\universal\debug\app-universal-debug.apk` |
| Per-ABI debug APKs (`--split-per-abi`) | `...\outputs\apk\arm64\debug\`, `...\armv7\debug\`, etc. |

Debug APKs are signed with the standard Android debug key, so they install
directly:

```sh
adb install -r "src-tauri\gen\android\app\build\outputs\apk\universal\debug\app-universal-debug.apk"
```

### Release build (APK / AAB)

```sh
yarn tauri android build
```

This builds both the APK and the AAB by default. Use `--apk` or `--aab` to build
only one, and `--split-per-abi` for smaller per-CPU packages.

| Artifact | Path |
| --- | --- |
| Universal release APK | `src-tauri\gen\android\app\build\outputs\apk\universal\release\app-universal-release-unsigned.apk` |
| Per-ABI release APKs (`--split-per-abi`) | `src-tauri\gen\android\app\build\outputs\apk\arm64\release\`, `...\armv7\release\`, etc. |
| App Bundle for Play Store | `src-tauri\gen\android\app\build\outputs\bundle\universalRelease\app-universal-release.aab` |

Without a signing configuration the release APK is named
`app-universal-release-unsigned.apk` and **cannot be installed**; set up signing
below, or test with a `--debug` build.

### Signing the Android release

Android requires every release APK/AAB to be signed with your own keystore.

1. Create a keystore (use `keytool.exe` from the JDK; it is also inside Android
   Studio under `jbr\bin`):

   ```powershell
   keytool -genkeypair -v -keystore "$env:USERPROFILE\upload-keystore.jks" `
     -keyalg RSA -keysize 2048 -validity 10000 -alias upload
   ```

   Keep the keystore file out of source control.

2. Create `src-tauri\gen\android\keystore.properties` (already gitignored):

   ```properties
   password=your-keystore-password
   keyAlias=upload
   storeFile=C\:\\Users\\<you>\\upload-keystore.jks
   ```

3. The `release` signing config is already wired in
   `src-tauri\gen\android\app\build.gradle.kts`. It is created only when
   `keystore.properties` exists, so leaving that file out keeps producing the
   unsigned release build described above. No Gradle edits are needed for the
   normal case.

4. Rebuild:

   ```sh
   yarn tauri android build --apk
   ```

   The output is now `app-universal-release.apk` (signed). Install it with
   `adb install -r`, or upload the `.aab` to the Play Console.

As an alternative to editing the Gradle file, run `yarn tauri android build -o`
to open the project in Android Studio and use **Build → Generate Signed
Bundle / APK**.

### Install on a tablet without a cable

- Install over Wi-Fi: pair once with `adb pair <ip>:<port>` and connect with
  `adb connect <ip>:<port>`, then run `adb install -r <apk>`.
- Or copy the signed APK to the tablet and open it, allowing installs from the
  file manager when prompted.

---

## Continuous integration

`.github/workflows/build.yml` builds every target on GitHub Actions and
uploads the packages as workflow artifacts:

| Job | Runner | Artifacts |
| --- | --- | --- |
| Desktop (`windows-x64`) | `windows-latest` | MSI and NSIS installers |
| Desktop (`macos-universal`) | `macos-latest` | Universal `.app` and `.dmg` (arm64 + x64) |
| Desktop (`linux-x64`) | `ubuntu-22.04` | `.deb` and `.rpm` |
| Android | `ubuntu-latest` | Signed release APK and AAB |

- Triggers: publishing a GitHub release (`release: published`) and manual
  `workflow_dispatch` runs. A push to `master` no longer starts a build.
  Installers are also uploaded as workflow artifacts, so they can be downloaded
  from the run summary (`inkwell-windows-x64`, `inkwell-macos-universal`,
  `inkwell-linux-x64`, `inkwell-android`).
- When the run was started by a release, a final `release` job downloads every
  artifact and attaches the installers, APK and AAB to that release
  (`softprops/action-gh-release`). It only runs after all three desktop targets
  and Android succeed, so a failed target never publishes a partial release.
  `workflow_dispatch` runs build and upload artifacts only.
- Release checklist: bump `version` in `src-tauri/tauri.conf.json` and
  `package.json`, commit, then publish a GitHub release with a `v*` tag on that
  commit.
- Toolchain: Node 22, Yarn 1.22.22, Rust stable, JDK 21, Android SDK Platform
  37.0, Build-Tools 37.0.0, and NDK 27.2.12479018.
- Desktop builds are unsigned: no Windows code-signing certificate and no Apple
  Developer ID, so the macOS app is not notarized. SmartScreen and Gatekeeper
  will warn on other machines.
- Android signing is optional. Add the repository secrets
  `ANDROID_KEYSTORE_BASE64` (base64 of the upload keystore),
  `ANDROID_KEYSTORE_PASSWORD`, and `ANDROID_KEY_ALIAS`. The workflow then writes
  `keystore.properties` and builds a signed release APK and AAB. Without those
  secrets it generates a throwaway keystore on the runner and signs the release
  build with that, so the artifact is installable (installing a later build over
  it needs an uninstall first, because each run uses a different key).
- The Linux job builds only `.deb` and `.rpm`. The AppImage bundles WebKitGTK
  and is 70-100 MB even though the app itself is a few MB, so it is left out of
  CI; build it locally with `yarn tauri build --bundles appimage`.
- The Android job never builds a debug APK because it keeps Rust debug symbols:
  a universal debug APK is around 500 MB, while the universal release APK is
  around 20 MB and the AAB around 10 MB.

To reproduce a CI build locally, use the same versions and run
`yarn install --frozen-lockfile` before `yarn tauri build`.

## Clean rebuilds

- Frontend only: delete `build/` and `.svelte-kit/`, then rerun
  `yarn tauri build`.
- Rust artifacts: `cargo clean --manifest-path src-tauri/Cargo.toml`
  (deletes `src-tauri/target`; the next build is slow).
- Android Gradle cache: delete `src-tauri/gen/android/app/build` and
  `src-tauri/gen/android/.gradle`.
- Regenerate the Android project (destructive): `yarn tauri android init`.

## Troubleshooting

- **Port 1420 already in use / `tauri dev` fails to start.** Vite uses
  `strictPort`; stop the other process or close the stale dev server.
- **Android build fails creating a symlink on Windows.** Enable Developer Mode.
- **`NDK not found` or Gradle cannot find the SDK.** Check `NDK_HOME`,
  `ANDROID_HOME`, and `src-tauri/gen/android/local.properties`.
- **`Failed to find package 'platforms;android-37'`.** API 37 is a
  minor-versioned SDK release; the package is `platforms;android-37.0`. Install
  that package instead (`sdkmanager "platforms;android-37.0"`). AGP 9.1.1 or
  newer resolves `compileSdk = 37` against the `android-37.0` platform
  directory.
- **`Unsupported class file major version`.** The JDK is too old; install JDK
  17+ (Android Studio's JBR) and point `JAVA_HOME` at it.
- **Release APK is `-unsigned.apk`.** Configure signing (above) or build with
  `--debug` for testing.
- **Installer build fails downloading WiX/NSIS.** The first bundle run needs
  network access; `yarn tauri build --bundles nsis` is the lightest option.
- **SmartScreen warns about the exe/installer.** Expected for unsigned builds;
  sign the artifacts or use a code-signing certificate.

## Version bumps

When releasing a new version, update:

- `package.json` (`version`)
- `src-tauri/tauri.conf.json` (`version`)
- `src-tauri/Cargo.toml` (`version`; commit the updated `Cargo.lock`)

Android picks up the version into
`src-tauri/gen/android/app/tauri.properties` during the build
(`tauri.android.versionName` / `versionCode`), so no manual Gradle edit is
needed.
