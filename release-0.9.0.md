# Inkwell 0.9.0

This release adds direct `.inkwell` project import into the cloud gallery.

## Highlights

### Import to cloud
- Added an **Import to cloud** button to the Cloud gallery tab (available when signed in with Discord).
- Picks a local `.inkwell` project file, validates it with the normal project loader (manifest shape, format version, layer count cap, and layer image dimensions), and uploads it as a new cloud project owned by the signed-in user.
- The uploaded snapshot is re-encoded and paired with a fresh gallery thumbnail, so imported projects open, autosave, and sync in real time like cloud projects created in the app.
- Imported names are trimmed and capped to the PocketBase `name` limit, falling back to "Imported project" when empty.
- Import errors are shown in the gallery error dialog without replacing the currently open project.

### Tooling
- Added `scripts/psd-to-inkwell.mjs`, a small standalone converter that turns a PSD file into an `.inkwell` project suitable for local import or import to cloud.

## Upgrade notes
- No PocketBase or room service changes are required for this release.
- Existing local and cloud projects are unchanged. Imported `.inkwell` files are uploaded as new cloud projects and are not removed from local storage.
