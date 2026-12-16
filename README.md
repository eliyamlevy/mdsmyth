# mdsmyth

A simple Markdown reader and editor for macOS, built with Tauri.

## Features

- Tabs, with Back/Forward and links between Markdown files
- Live formatting while editing, plus a rendered Preview (⌘E)
- Table of contents rail, find in page (⌘F) and per-tab zoom
- Themes with editable colors and JSON import/export
- Session restore, unsaved-change warnings and outside-change detection

## Development

Requires Node.js and Rust.

```bash
npm install
npx tauri dev                  # run while developing
npx tauri build --bundles app  # build mdsmyth.app
```

The app is written to `src-tauri/target/release/bundle/macos/`.
