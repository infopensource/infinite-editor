# Development

中文编译与本机安装步骤见 [安装指南（Arch Linux 桌面版）](INSTALL.zh-CN.md)。

## Plugins and AI assistant

Use **插件管理** in the left activity bar to install, enable, configure or uninstall independent plugins. The optional **引注与参考文献** plugin adds citation commands to the Insert ribbon. [Plugin instructions](plugins/references/README.md). Enable
the optional Agent package and grant its capabilities, then open
**AI 助手** to configure an HTTPS provider and a tool-capable text model. Chat is
read-only; Agent proposes reviewed, undoable document edits. See the
[plugin guide](web/plugins/README.md) and [independent plugin sources](plugins/README.md).

Each plugin under `plugins/` is a separate npm project with its own lockfile,
tests and build output. For example, run `npm ci`, `npm test` and `npm run build`
inside `plugins/document-tools`; install the resulting `dist/*.infplugin.json`
through the plugin manager. Run `npm --prefix plugins/references ci` before the first batch build to install the citation dependencies. The root `npm run build:plugins` still builds and
collects all bundled plugins, and `npm run test:plugins` runs their unit tests.

Extensions use SDK 2.0, `package.json` contributions and `activate(context)`.
The public API supports editor commands, document edits, sidebars, custom views,
extension dependencies and main-page DOM access. Desktop extensions can also use
language-independent JSON-RPC backends; a Python example lives in
[`examples/plugins/python-tools`](examples/plugins/python-tools/package.json).
Existing bundled plugins and their saved settings migrate automatically.

## User settings

Desktop preferences are stored in a user-editable `settings.toml`:

- Linux: `$XDG_CONFIG_HOME/infinite-editor/settings.toml`, or
  `~/.config/infinite-editor/settings.toml` when XDG_CONFIG_HOME is unset.
- macOS: `~/Library/Application Support/infinite-editor/settings.toml`.
- Windows: `%APPDATA%/infinite-editor/settings.toml`.

See [settings.example.toml](settings.example.toml) for the configuration format.
Currently `[appearance].dialog_style` accepts `"a"` (native) or `"b"` (office).
The file is created on first launch, importing the old localStorage preference
when available. Existing settings files take precedence. UI changes save
automatically; restart after manual edits. Invalid files are reported rather
than overwritten. Saving preserves unknown fields, but reformats TOML and
does not preserve comments. Web builds continue using localStorage.

Document layout files and `Dioxus.toml` remain separate from user preferences.
**文件 → 设置 → 全局默认注释类型** selects `endnote` or `footnote` for
documents that follow the editor default. Desktop stores it as
`[notes].default_kind` in the user `settings.toml`; web builds use the
`infinite-editor.default-note-kind` localStorage key. The built-in default is
`endnote`. Changing it applies to inheriting documents without marking their
content or layout as modified.

## Document templates

Choose a template under **排版** to change the layout without editing the
Markdown. Try the [official notice](examples/official.md) or the bilingual
[newspaper](examples/newspaper.md). The newspaper uses a full-width headline,
a drop cap, and two balanced columns. Narrow previews use one column.
Paged editing and PDF use one column throughout documents containing tables
or footnote definitions to preserve their layout.

In the desktop app, export a PDF from **文件 → 导出 → PDF 精确版式**.
Open **更多模板** for the journal layout and three single-column
styles inspired by Physical Review, Nature, and PLOS ONE. Physical Review
uses compact serif text on US Letter. Nature uses a larger serif title and
sans-serif section headings. PLOS ONE uses double-spaced manuscript text.
These presets cover typography and layout. Use the journal's current submission
instructions for required sections, references, and supplementary material.
Try the [English manuscript sample](examples/academic-paper-en.md).

Select **导入模板** to import a UTF-8 `.ietheme` or `.toml` file (up to 16 KiB).
An imported theme joins the local theme library and applies to the current
document. The document also stores the applied settings, so a saved layout or
package opens with the same theme on another machine. Reimporting the same
`id` updates the library entry. Removing a library entry leaves saved documents
and the current layout with their applied settings.

Author a theme from [Field Notes](examples/themes/field-notes.ietheme). The
top-level keys are `version = 1`, a lowercase `id` made of letters, digits,
and hyphens, and a display `name`. The optional `[style]` table accepts:

| Settings | Values |
| --- | --- |
| `paper`, `language` | `a4`, `a5`, `letter` / `english`, `chinese` |
| `font`, `heading_font` | `times`, `georgia`, `sans`, `cjk-serif`, `cjk-sans` |
| `body_size_pt`, `title_size_pt`, `section_size_pt` | 8–18, 14–32, and 10–20 pt |
| `line_height`, `paragraph_spacing_pt` | 1.15–2.5, and 0–20 pt |
| `margin_mm`, `body_indent_em` | 14–32 mm, and 0–3 em |
| `title_alignment`, `section_alignment`, `abstract_alignment` | `start` or `center` |
| `abstract_style`, `abstract_label` | `plain`, `ruled`, or `tinted` / label text |
| `section_rule`, `hyphenation`, `accent` | Booleans for rule and hyphenation / `#RRGGBB` for accent |

The format accepts these settings directly and does not run CSS or scripts from
a theme file. Unspecified settings use the version 1 defaults. Automatic
hyphenation uses the browser's language dictionaries.

Use **插入 → 作者** to enter authors, affiliations, and correspondence in a
form. You can also write `<authors>` directly below the paper title. Each row uses a
self-closing tag. Authors refer to affiliations by ID, and the optional
`email` field marks a corresponding author.

```markdown
<authors>
<author name="Lin Chen" affiliations="cs, lab" email="lin@example.org" />
<author name="Sam Lee" affiliations="cs" />

<affiliation id="cs" name="Example University" />
<affiliation id="lab" name="Example Institute" />
</authors>
```

Affiliation numbers follow the order in which authors first use them.
Use **编辑作者** in rich editing to edit the fields and reorder people. A singular
`<author>` block is also supported for free-form Markdown bylines.
See the [English manuscript sample](examples/academic-paper-en.md).

Use **插入 → 摘要** to insert an abstract. In rich editing, select **编辑标题**
next to the abstract to change its title. In source mode, use
`<abstract title="Research summary">` and `</abstract>`, with blank lines
around the block. Markdown, math and references work inside it.
An omitted or empty title uses the theme’s default abstract label. The title is used in preview and PDF. See
[the sample paper](examples/academic-paper.md). The theme gallery uses static
miniatures and keeps the existing editor and document history when switching.

## Document formats

The [Chinese table and notes manual](document/TABLE_EDITING.md) covers grid tables, notes inside cells, and pagination and layout metadata.

For an editable feature walkthrough, open
[`examples/test-document.ipkg`](examples/test-document.ipkg) or its matching
[`document.md`](examples/test-document/document.md). The
[demo checklist](examples/test-document/README.md) covers document content,
footnotes/endnotes, inherited defaults, page furniture, editing interactions,
settings, saving, and export. Extreme pagination cases remain in the
[long-paragraph fixture](examples/long-paragraph-test/README.md).

Infinite Editor keeps Markdown as the source of truth and stores presentation
settings in a human-readable TOML sidecar:

```text
proposal.md
proposal.layout.toml
proposal.assets/
```

Opening `proposal.md` automatically loads `proposal.layout.toml` when it is
present and otherwise uses the default A4 layout. Saving a loose document writes
both files. Markdown-only export remains available for interoperability.
On desktop, dropping one supported file onto the editor opens it through the
same path as **Open With**. Markdown and `.ipkg` retain their file location;
PDF and Office documents are imported into new Markdown tabs. Opening a folder
sets the explorer root. Opening a document adds a tab or focuses its existing
tab, preserving drafts in the other tabs. Linux file managers that provide a `file://` URL
instead of a file object are handled the same way.

Closing the desktop window (including a system close request such as Alt+F4)
checks all open documents for unsaved changes. Choose **Save and exit**,
**Don't save**, or **Cancel**. Cancelling the save dialog or a failed save keeps
the editor open; changes made during saving must be saved before exiting.

Portable `.ipkg` files are ZIP containers with a fixed manifest:

```text
proposal.ipkg
├── manifest.toml
├── proposal.md
├── proposal.layout.toml
└── proposal.assets/
```

The package reader validates entry paths, symlinks, file counts and expanded
sizes before reading content. Package saves are written to a temporary sibling
and then atomically replace the previous package. The format and layout schema
are independently versioned for future migrations.

### WYSIWYG editing

The paged document is the primary editor rather than a read-only preview.
The editable DOM updates immediately, while each input is committed as a
minimal Markdown transaction. Every transaction and render acknowledgement
carries a document revision and an edit revision, so an asynchronous older
render can never overwrite newer input. Automatic page fragments carry stable
block identifiers, so a paragraph split across physical pages is saved as one
Markdown paragraph. Only the explicit page-break marker is persisted.

The Home ribbon applies Markdown-compatible headings, paragraphs, emphasis,
strikethrough, code blocks, lists, quotes, and rules to the current selection.
The Insert ribbon can add a persistent page break. `Ctrl/Cmd+B` and
`Ctrl/Cmd+I` work directly inside the page.

`Tab` and `Shift+Tab` indent and outdent the current paragraph or all blocks
touched by a selection, including selections spanning body text and lists.
List siblings move together; selected parent items carry their sublists once.
The first item, which has no preceding parent item, uses a visual indent.
In text, `Backspace` deletes characters or the selection. At paragraph start,
it removes visual indentation, the list marker, and enclosing list levels in
separate presses; an empty body paragraph stays empty until all its list levels
are removed. A further press deletes its boundary to the preceding paragraph.
`Enter` splits a populated list heading or body paragraph. An empty marker
returns to its parent list; an empty body paragraph becomes an item of the
parent list. Repeated presses exit one level at a time, eventually reaching
ordinary body text. After a sublist, the next item resumes its parent's list.
Remove an empty marker with `Backspace` to start body text inside a list item.
Exiting a blank paragraph preserves the depth, marker and numbering of later
items and their sublists. Split list continuations retain their original
ancestry without displaying a duplicate heading; they persist through the
`infinite-editor:continuation` metadata comment.
Each indentation operation is a separate undo step and retains the selection.
Body and first-item visual indents persist as trailing `infinite-editor:indent`
and `infinite-editor:list-indent` comments, alongside paragraph alignment.

Select text and choose **超链接** in the Home or Insert ribbon, or press
`Ctrl/Cmd+K`, to edit its display text and destination.
Place the caret inside a link to edit the whole link; double-clicking a link
also opens its editor in WYSIWYG mode. **移除链接** (or `Ctrl/Cmd+Shift+K`)
removes the link from the selection, preserving the text and formatting.
The dialog also offers **移除链接**, Enter in the address field applies the
change, and Escape cancels. Link changes support undo/redo in both modes.
Hover over a link to see its destination and **Ctrl + 单击打开链接**.
Ordinary clicks keep editing; `Ctrl+click` opens the link in a new browser tab
or the desktop system browser. macOS also supports `Cmd+click`. The Markdown
preview follows the same rule, and document bookmarks scroll to their target.

Source and WYSIWYG modes share one CodeMirror `EditorState` transaction history.
WYSIWYG blocks carry their UTF-16 Markdown source ranges, so an edit replaces
only the affected source block while leaving unrelated Markdown spelling and
spacing untouched. Undo and redo operate on Markdown transactions in either
mode through the ribbon, `Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`, or `Ctrl/Cmd+Y`.
The source editor, Rust parser, WYSIWYG renderer, and serializer all use the
same GFM dialect, including strikethrough and tables.
Footnote references appear inline, and footnote definitions wrap as editable
paragraphs in the WYSIWYG view.

### Footnotes and endnotes

Unmarked notes such as `[^1]` or `[^source]` default to **endnotes**, retaining
their existing editable position in the document. Endnotes are never moved to
the end automatically. Identifiers of the form `[^f1]`, `[^f2]`, etc. explicitly
select **footnotes**. Numeric footnotes display as superscripts in first-reference
order. Repeated references share a number, and renumbering leaves the Markdown
identifiers intact. Write `[^\f1]` in both the
reference and definition to show [f1]. Identifiers of the form
`[^e1]`, `[^e2]`, etc. explicitly select **endnotes**.
Other identifiers use **布局 → 默认注释类型**, which offers **跟随全局**, **脚注**,
and **尾注**. New documents and layouts without a note setting inherit the editor
default. An explicit document override is saved in its layout file and `.ipkg`
package:

```toml
[notes]
default_kind = "endnote" # or "footnote"
```

Choosing **跟随全局** omits this field when saving. Existing explicit values
continue to override the editor preference. Precedence is: explicit `f`/`e`
identifier, document override, editor preference, built-in `endnote` default.
Export freezes the effective default in its snapshot without changing the saved
document's inheritance setting.

In paged WYSIWYG, PDF, and paged image output, referenced footnotes reserve space
at the bottom of the page containing their first reference. Short footnotes stay
together when space permits; long text continues on subsequent pages. Repeated references share one
definition. Footnotes remain directly editable and use the existing Markdown
history and identifiers. In Seamless mode and the unpaged Markdown preview,
all definitions remain at their source positions. Unreferenced definitions stay
visible at their source positions in every mode. Indivisible note content too
large for a page reports a layout error rather than being silently clipped.

### Explicit page breaks

Paged layouts use real browser measurements to flow rendered Markdown across
physical pages. Add an explicit break without sacrificing Markdown compatibility
by placing this comment on its own line:

```md
<!-- infinite-editor:page-break -->
```

Other Markdown readers ignore the comment, while Infinite Editor starts the next
block on a new page. Seamless mode intentionally ignores explicit page breaks.

### Images, fonts, and export

Relative Markdown images are resolved from the layout's resource root in both
loose projects and `.ipkg` packages. A layout can also declare embedded fonts:

```toml
[resources]
root = "proposal.assets"

[[resources.fonts]]
family = "Source Han Sans SC"
path = "fonts/source-han-sans-sc.woff2"
weight = 400
style = "normal"
```

The editor converts supported images and fonts to in-memory URLs, so loose and
packaged documents use the same rendering path. PDF export generates a
self-contained print page, waits for images and fonts, applies the configured
physical page size, and prints it with an installed Chromium, Google Chrome, or
Microsoft Edge browser. The PDF is created as a temporary sibling and only
replaces the selected destination after successful validation.

DOCX and ODT export require Pandoc and the browser above. The browser first
lays out the document; Pandoc converts the resulting page fragments into
editable paragraphs, tables, images, and native math. The exporter writes
physical paper size, margins, typography, native three-column headers and
footers, first-page visibility, and dynamic page-number/total-page fields into
the Office package. Automatic and explicit browser page boundaries become
native page breaks. Fonts and line metrics can still vary between office
applications; the **PDF 精确版式** option preserves the rendered layout with
selectable text. Seamless documents use A4 for editable Office output.

PNG and JPEG export use the same browser layout at 150 DPI. One page uses the
selected filename; multiple pages use `proposal-1.png`, `proposal-2.png`, etc.
The **长图 PNG** option uses continuous layout exported at
1120 CSS pixels wide and 2× resolution, without page gaps, header/footer
repetition, or page-break markers. Vertical tiles are streamed into one PNG
to avoid a full-document screenshot buffer. Choosing PNG while already in
Seamless mode also produces a long image. Export doesn't change the editor's
paper mode. PDF requires a fixed paper size; image export no longer needs
Poppler or an image-conversion executable.

## Source layout

```text
src/
  components/word/
    workspace.rs     Workspace composition and document actions
    chrome/          Title bar, tabs, ribbon, fonts and status bar
    editor/          Editing surfaces, session bridge, analysis and layout
    dialogs/         Open, save-confirmation and page-furniture dialogs
    files/           File actions, backstage, explorer and package access
    plugins/         Plugin host, native credentials and file adapters
    platform/        Background workers, clipboard and WebView evaluation
  document/render.rs Shared document HTML and font CSS for preview/export
  engine/            Markdown, AST, table parsing and word counting
  storage/           Document persistence
  export/            PDF, Office and image export
web/
  wysiwyg/           Production ProseMirror editor modules
  document_renderer/ Production preview and pagination modules
  plugins/           Plugin runtime, SDK bridge and host UI
  tests/browser/     Browser regression and profiling entry points
```

`src/components/word/mod.rs` exposes the workspace and font bootstrap; internal
modules are grouped by responsibility. Export uses the shared document renderer
directly and does not import UI components. `assets/*.js` are generated bundles;
edit their sources in `web/`. Node unit tests keep the existing `web/*.test.js`
entry points and test command.
Browser test scripts in `scripts/` select fixtures from `web/tests/browser/`.
The early standalone table prototype is retained in `previews/table-editing/`,
including its independent model, interaction tests and local preview server.

## Build

For a complete Arch Linux desktop build and per-user installation walkthrough,
see the [Chinese installation guide](INSTALL.zh-CN.md).

Install the Rust toolchain and Dioxus CLI 0.7. The committed files in `assets/`
already contain the browser editor bundles. If you edit `web/editor.js`, run
`npm ci` once and `npm run build:editor` before building the application.

### Linux desktop

Install GTK 3 and WebKit2GTK 4.1 development libraries, then run:

```sh
dx serve --linux
dx build --linux --release
```

To appear in the file manager's **Open With** menu for Markdown, `.ipkg`,
PDF, Word, and other supported documents, register the desktop build for your
user account:

```sh
scripts/install-desktop-entry.sh target/dx/infinite-editor/release/linux/app/infinite-editor
```

This adds a desktop entry and a MIME definition for `.ipkg` without changing
the default application for existing document types. Rerun it after moving or
rebuilding the app at a different path.

### Windows x64 from Linux

Install MinGW-w64, `zip`, and the Windows GNU Rust target, then run:

```sh
rustup target add x86_64-pc-windows-gnu
scripts/build-windows-x64.sh
```

The script builds in release mode, includes the x64 `WebView2Loader.dll`, and
creates `target/dx/infinite-editor/release/windows/InfiniteEditor-0.1.0-windows-x64.zip`.
Extract the archive on Windows and run `app/infinite-editor.exe`. Microsoft Edge
WebView2 Runtime must be installed on that computer. The MinGW linker wrapper in
`scripts/mingw-dx-linker.sh` translates the Windows subsystem flags emitted by
Dioxus CLI for this target.

To add **使用 Infinite Editor 打开** to the file context menu, keep the extracted
`app/` directory in a permanent location, then run the bundled
`register-windows-context-menu.ps1` in PowerShell. It registers supported
Markdown, `.ipkg`, PDF, Office, and other import formats for the current user.
From the extracted archive directory, run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\register-windows-context-menu.ps1
```

Windows 11 may show the command under **显示更多选项**. Run the same script with
`-Unregister` to remove the entries, or rerun it after moving the `app/` directory.
Choosing `infinite-editor.exe` from **打开方式** also opens the selected file without
registering the context menu. Imported formats open as unsaved documents; save
them as `.md` or `.ipkg` to keep edits.

### macOS desktop

On macOS with the Apple command line tools installed, run:

```sh
dx build --macos --release
```

### Web

Install the WebAssembly Rust target and build without the default desktop
feature:

```sh
rustup target add wasm32-unknown-unknown
dx build --web --no-default-features --features web
dx build --web --release --no-default-features --features web
```

The Web build does not include native file dialogs, local filesystem actions,
or desktop export tools. Release builds also need a writable Dioxus CLI tool
cache for its `wasm-opt` executable.

## Tests

```sh
npm ci
npm --prefix plugins/references ci
npm test
npm run test:links-browser
cargo clippy --all-targets --features desktop -- -D warnings
cargo check --target x86_64-pc-windows-gnu --features desktop
cargo check --target wasm32-unknown-unknown --no-default-features --features web
```

### IPKG workspaces and compatibility

`.ipkg` is the default native save format. Each ZIP workspace contains the
validated `infinite-editor-package` manifest, its document/layout entries, and
arbitrary files or directories. Unrecognized binary attachments survive saving
and Save As. Existing `.infdoc` and `.idoc` packages remain readable; opening an
Idris `.ipkg` does not convert it or treat its text as an Infinite workspace.
Save writes each tab back to its original format. Choose **Save As** to convert between a Markdown project and a portable document package.

The file explorer shows the live workspace tree, including generated manifest,
body, layout, images, fonts, and other attachments. Open a member in its own tab to edit UTF-8 text, Markdown source, layout TOML,
or the manifest. Images have a preview and binary files have a hex editor. Workspace file changes are staged in the document and committed by
Save/autosave; they participate in the document's unsaved-change check.

The reusable Rust API is `document::package::PackageWorkspace`: `list`, `read`,
`write`, and `remove`. It has no UI or AI dependency. The same read/list functions
feed the file explorer, and `sdk.package` exposes workspace operations to every
plugin that declares `package.read` / `package.write`. Creation uses a null
expected version; overwrite and deletion require the SHA-256 returned by read.
Manifest ownership and entry-file validation protect the workspace structure.
Plugin body edits continue through `sdk.document.propose` for review and undo.

Automatic approval is a host-owned per-plugin preference, never a model flag.
Ordinary document edits and workspace file changes can be approved automatically
in an editable mode. External resources in document edits still need explicit
review. **Automatically approve files outside the package** is a separate,
default-off checkbox in the approval menu: unless both switches are enabled,
every external directory listing, file read, and file write asks for permission.
Disabling or revoking a plugin resets both approval preferences. Chat stays
read-only; package file changes do not enter the editor's text undo history.
