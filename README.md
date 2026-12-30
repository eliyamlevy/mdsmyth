# mdsmyth

A small Markdown reader and editor for macOS, built with [Tauri](https://tauri.app).
Read your notes rendered, edit them with the formatting applied as you type, and
track work on a board where every ticket is a Markdown file.

![mdsmyth showing a rendered document with tabs and the table of contents rail](docs/screenshots/preview.png)

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Build it yourself](#build-it-yourself)
- [Using mdsmyth](#using-mdsmyth)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Boards](#boards)
- [Running code](#running-code)
- [Vim mode](#vim-mode)
- [Themes](#themes)
- [Your data](#your-data)
- [Development](#development)
- [Known limitations](#known-limitations)

## Features

**Reading and writing**

- Rendered **Preview** with tables, task lists, code blocks and local images
- **Edit** mode that formats Markdown live and keeps the symbols, dimmed
- A folding Markdown reference sheet while you edit
- Optional [Vim mode](#vim-mode) that reads mappings from your vimrc
- Find in page and zoom that is remembered per tab
- [Run Go and Python](#running-code) code blocks in a sandboxed terminal

**Getting around**

- Tabs you can drag to reorder, with Back and Forward history in each
- Links between Markdown files open inside the app
- A table of contents rail that leans toward your pointer, with trackpad haptics

**Tracking work**

- A [board](#boards) of tickets, where each ticket is a Markdown file
- Your own columns, parent epics, comments and a history of every change

**Keeping your work safe**

- Warns before discarding unsaved changes
- Notices when another program changes an open file
- Restores your tabs at the next launch

**Making it yours**

- Built-in light and dark themes, plus several others
- A color picker for each kind of text, saved themes, and JSON import/export

## Screenshots

### Board

![A board with epics, four columns and ticket cards](docs/screenshots/board.png)

### Ticket page

![A ticket page with its fields, sub-tickets and checklist](docs/screenshots/ticket.png)

### Edit mode

![Edit mode with live formatting and the Markdown reference sheet open](docs/screenshots/editor.png)

### Settings

![Settings page with theme choices and color pickers](docs/screenshots/settings.png)

### A few themes

| Jellybeans | Hacker |
|---|---|
| ![Jellybeans theme](docs/screenshots/theme-jellybeans.png) | ![Hacker theme](docs/screenshots/theme-hacker.png) |
| **Sepia** | **Synthwave** |
| ![Sepia theme](docs/screenshots/theme-sepia.png) | ![Synthwave theme](docs/screenshots/theme-synthwave.png) |

## Build it yourself

Built and tested on macOS only.

### 1. One-time setup

Install Apple's command line tools:

```bash
xcode-select --install
```

Then install [Node.js](https://nodejs.org) 18 or newer, and Rust from
[rustup.rs](https://rustup.rs). Open a new terminal afterwards.

[Docker](https://www.docker.com/products/docker-desktop/) is optional, and only
needed for [running code blocks](#running-code).

### 2. Get the code and install packages

```bash
git clone https://github.com/eliyamlevy/mdsmyth.git
```

```bash
cd mdsmyth
```

```bash
npm ci
```

### 3. Build the app

```bash
npx tauri build --bundles app
```

The first build takes several minutes while Rust downloads and compiles
everything. The app is written to
`src-tauri/target/release/bundle/macos/mdsmyth.app`; drag it into Applications.

## Using mdsmyth

- **Open files** with the Open button, `⌘O`, or by dropping them on the window.
  Supported extensions are `.md`, `.markdown`, `.mdown` and `.txt`.
- **Switch modes** with the Edit / Preview control or `⌘E`. Files open in
  Preview; new documents start in Edit.
- **Follow a link** by clicking it. A linked Markdown file replaces the current
  page (`Shift`-click for a new tab), and web links open in your browser. In Edit
  mode, `Option`-click a link to place the cursor in it instead.
- **Rearrange tabs** by dragging them. `Esc` cancels a drag. A tab with a small
  column icon is a board.
- **Jump around** with the pins on the right edge: one per heading, longer for
  bigger headings. Click one, or drag along them.

## Keyboard shortcuts

| Action | Shortcut |
|---|---|
| New document | `⌘N` |
| Open | `⌘O` |
| Open board folder | `⇧⌘O` |
| Save / Save As | `⌘S` / `⇧⌘S` |
| Close tab | `⌘W` |
| Next / previous tab | `⌃Tab` / `⌃⇧Tab` |
| Back / Forward | `⌘[` / `⌘]` |
| Edit / Preview | `⌘E` |
| Vim mode on / off | `⇧⌘V` |
| Find | `⌘F` |
| Find next / previous | `⌘G` / `⇧⌘G` |
| Zoom in / out / reset | `⌘=` / `⌘-` / `⌘0` |
| Undo / Redo | `⌘Z` / `⇧⌘Z` |
| Post a comment, or save a ticket edit | `⌘Return` |
| Settings | `⌘,` |
| Quit | `⌘Q` |

## Boards

Press `⇧⌘O` and choose a folder. Markdown files in it become tickets; opening a
folder for the first time does not change anything in it. The **Board** button
returns to the board you have open, or had open last, and asks for a folder if
there is none.

- **Move a ticket** by dragging its card, or with Status on its page.
- **Open a ticket** by clicking it. Edit its text, tick its checklist, and add
  comments. **Show Markdown** reveals the file behind it.
- **Break up a ticket** with **+ Sub-ticket** on its page, or choose a Parent on an
  existing ticket. The board shows only the parent, with how many of its
  sub-tickets are done; open it to see the list. A sub-ticket links back to its
  parent.
- **Leave work open-ended** by ticking **No due date** on its page.
- **Delete a ticket or epic** from its page. The file goes to the Trash, and an
  epic's tickets and a ticket's sub-tickets stay on the board.
- **Set up columns** with **Columns**: add, rename, reorder or remove them, and
  pick the one that counts as done. Tickets with no matching column are listed
  under Unsorted.
- **Group tickets** with **+ Epic**, then choose the epic on a ticket's page. An
  epic's arrow opens its own page.
- **Filter by epic** by clicking one or more above the board; click again to turn
  one off, or **Show all** to clear them. New tickets go into the epic you clicked
  last. Epics that do not fit on one row are behind a **more** button.
- **Mark a ticket as blocked** with Blocked by. Its card shows what it is waiting
  on until that ticket is done.
- **See what changed** under History on a ticket's page, with the time of each
  change and the text before and after an edit.
- **Save an edit** to a ticket's text with **Save**, `⌘S` or `⌘Return`.

Cards are sorted by priority, then due date.

| In the folder | Contents |
|---|---|
| `board.md` | Column names and order |
| `tickets/` | One file per ticket (files directly in the folder count too) |
| `epics/` | One file per epic |
| `comments/` | Comments, one file per ticket |
| `.history/` | Every version of each ticket |

A ticket looks like this. Every field is optional:

```markdown
---
status: started
priority: high
epic: first-release.md
parent: better-editing-tools.md
due: 2027-01-12
blocked_by: sign-build.md
tags: [editor]
---
# Vim mode

What needs doing.

- [x] Motions
- [ ] Visual mode
```

The first change adds an `id`, which ties the file to its comments and history, so
renaming the file keeps them. `epic`, `parent` and `blocked_by` refer to file names, so
those links do need updating after a rename. Edits made outside the board appear
in the history as one entry, the next time the board is shown.

## Running code

In Preview, `go` and `python` code blocks have a **Run** button. It opens a
terminal under the document, where you can type input and press `Ctrl+C`. When
the program ends you get a shell in the same container. **×** stops everything;
running another block replaces the current one.

This needs [Docker](https://www.docker.com/products/docker-desktop/) to be
running. The first run of each language downloads its image, after asking.

Each run gets a new container, which is deleted afterwards. It has:

- no network and no access to your files
- an unprivileged user, and only temporary space to write in
- at most 1 GB of memory, 2 CPUs, 256 processes and one hour

Only the standard libraries are available. Go blocks must be complete programs,
with `package main` and a `main` function.

## Vim mode

Press `⇧⌘V` (or **View → Toggle Vim Mode**). The mode shows in the status bar,
and the setting is remembered.

- **Modes:** normal, insert, visual and visual line
- **Motions:** `h j k l gj gk w b e W B E 0 ^ $ gg G { } % f F t T ; ,` with counts
- **Editing:** `d c y > <` with motions and text objects (`iw`, `a"`, `i(` …),
  `x s D C Y p P r J ~ o O . u Ctrl+r`
- **Search and commands:** `/ ? n N`, `:w :q :q! :wq :x` and `:<line number>`
- **Preview:** `j k gg G Ctrl+d Ctrl+u` scroll

It is a subset of Vim: there are no named registers, marks, macros, blockwise
selection or `:s` substitution. Commands for registers, marks, folds and macros
are ignored together with the key they take.

### Your vimrc

The first of `~/.vimrc`, `~/.vim/vimrc` and `~/.config/nvim/init.vim` is read
when Vim mode is on. Vimscript is never run. These are applied:

- `map`, `nmap`, `vmap`, `xmap`, `imap` and their `noremap` forms
- `let mapleader`
- `set ignorecase`, `smartcase`, `shiftwidth`, `tabstop`, `expandtab`

Everything else is skipped, including plugins, functions, `if` blocks and
`init.lua`.

## Themes

Choose a theme in Settings: System, Light, Dark, Original, Jellybeans, Hacker,
Amber, Sepia, Nord or Synthwave. Adjust any color, then save the result under a
name of your own.

**Export JSON** writes the current theme to a file, and **Import JSON** adds one:

```json
{
  "format": "mdsmyth-theme",
  "version": 1,
  "name": "My theme",
  "appearance": "dark",
  "colors": {
    "bg": "#101010",
    "panel": "#151515",
    "ink": "#e8e8d3",
    "h1": "#ffb964"
  }
}
```

Colors are `#rrggbb`. Any you leave out come from the Light or Dark theme,
according to `appearance`. The full list of color names is in
[`src/themes.js`](src/themes.js).

## Your data

Your documents stay where they are, as plain text files. The app keeps its own
state in `~/Library/Application Support/com.eliyam.mdsmyth/`:

| File | Contents |
|---|---|
| `settings.json` | Theme choice, color changes and saved themes |
| `session.json` | Open tabs and boards, and any unsaved text in document tabs |

The app also remembers, in its web view storage, the last board you opened,
whether Vim mode is on and whether the reference sheet is open. A board's own comments and history are kept
in its folder, not here.

Deleting these files resets the app. Note that `session.json` holds unsaved text
in plain form.

Rendered Markdown is sanitized before display. Remote images in a document are
loaded from their web address when you preview it.

## Development

Run the app with live reload:

```bash
npx tauri dev
```

`npm run dev` serves just the interface in a web browser, with a sample document
and a sample board. Opening and saving files needs the app.

The frontend is plain JavaScript bundled by [Vite](https://vitejs.dev), with
[marked](https://marked.js.org) and
[DOMPurify](https://github.com/cure53/DOMPurify) for Preview and
[xterm.js](https://xtermjs.org) for the terminal. The native side is a small Rust
program for file access, menus, haptics and running code in Docker.

```
index.html          window layout
src/
  main.js           tabs, editing, files, session
  markdown.js       live formatting in Edit mode
  links.js          resolving links and image paths
  images.js         loading local images
  tab-drag.js       dragging tabs to reorder them
  find.js           find in page
  terminal.js       Run buttons and the terminal
  toc.js            table of contents rail
  board.js          board and ticket pages
  board.css         board styling
  board-drag.js     dragging cards between columns
  board-store.js    the files in a board folder
  ticket.js         reading and changing ticket files
  board-demo.js     sample board for the browser preview
  memory-io.js      in-memory files, for tests and the sample
  reference.js      Markdown reference sheet
  vim.js            Vim engine
  vimrc.js          reading vimrc mappings and settings
  vim-ui.js         Vim cursor, keys and mode line
  theme.js          theme settings
  themes.js         theme colors and JSON format
  styles.css        styling for everything but boards
src-tauri/
  src/lib.rs        native commands and menu bar
  src/board.rs      file access for boards
  src/runtime.rs    containers for running code
  tauri.conf.json   app configuration
test/               tests for boards and the Vim engine
```

Test the board's file handling and the Vim engine with
`node --test test/*.test.js` (Node.js 20 or newer), and the native side with
`cargo test` in `src-tauri`. With Docker running, `cargo test -- --include-ignored`
also tests the code runner. The rest has no automated tests, so try changes in the
running app before committing them.

## Known limitations

- macOS only; Windows and Linux are untested.
- The build is not code-signed or notarized, so a copy sent to another Mac will
  be blocked by Gatekeeper. Building from source avoids this.
- Double-clicking a `.md` file in Finder does not open it in mdsmyth.
- Tables appear as plain text in Edit mode; Preview renders them.
- Undo history is not kept between launches.
- Unsaved text on a ticket page is not kept between launches, unlike unsaved
  text in a document tab.
- A board's history holds a full copy of a ticket for every change, so it grows
  over time.
