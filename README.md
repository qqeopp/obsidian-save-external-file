# Save External File

Save files opened from outside an Obsidian vault (such as Markdown, PDF, images, audio, and video) into the current vault, including local attachments referenced by Markdown files.

## Requirements

- Obsidian Desktop v1.14.4 or later (`isDesktopOnly: true`, as accessing files outside the vault requires desktop filesystem APIs).

## Filesystem Access and Privacy

Because this plugin imports files located outside the active vault, it performs **read-only** access on the local filesystem beyond the vault directory:

- **Reading external files**: When you trigger a save action, the plugin reads the externally opened file from its path on disk and copies it into the current vault.
- **Reading Markdown attachments**: When **Import local attachments** is enabled and you save an external `.md` file, the plugin reads local non-Markdown files referenced in that note and performs a bounded lookup in sibling attachment subdirectories next to the note to resolve bare wikilinks and embeds.
- **No external writes or deletions**: External source files and referenced attachments outside the vault are never modified or deleted. All file writes happen exclusively inside the active vault via Obsidian's Vault API.
- **Network and telemetry**: This plugin operates strictly locally and makes no network requests or telemetry calls.

## Usage

When an external file is open in a tab, save it into the current vault using any of the following entry points:

- **Tab header action**: Click the folder-input icon in the top-right action bar of an external file tab.
- **Tab context menu**: Right-click the tab header or open the tab options menu and select **Save to vault**.
- **Command palette**:
  - `Save current external file to vault`
  - `Save current external file to default folder`
  - `Save all open external files to vault`
- **Ribbon icon** (optional): Enable **Show ribbon icon** in plugin settings.

When the folder picker opens, browse the collapsible folder tree (or switch to a flat folder list in settings; click arrows or use `←`/`→` to expand/collapse, click a folder or press `Enter` to save), pick from quick access (default, recent, or vault root), or type to search and create a new folder path.

## Markdown Attachment Handling

When **Import local attachments** is enabled, local non-Markdown files referenced by an external `.md` file are copied into the vault and their links are rewritten.

Supported reference forms:

- Markdown embeds and links: `![alt](path)`, `![alt|200](path)`, `[text](path)`, `<path with spaces>`, balanced parentheses, optional titles, and `#fragment` subpaths
- Reference-style link definitions: `[id]: path`
- Wikilinks and embeds: `![[file]]`, `[[file#page=2|alias]]`, including files stored in sibling folders such as `<note>.assets/` or `assets/`
- HTML tags: `<img>`, `<video>`, `<audio>`, `<source>`, `<embed>`, `<object>`, `<iframe>`, and `<a href>`
- YAML frontmatter local file paths and wikilinks
- Relative paths, `file://` URIs, absolute local paths, and URL-encoded paths

Fenced code blocks, inline code spans, HTML comments, math blocks, remote URLs, and links to other Markdown files are left unchanged.

## Settings

| Setting | Description |
| --- | --- |
| **Default target folder** | Default vault folder for saved files. Leave empty for the vault root. |
| **Ask for destination folder** | Prompt for a destination folder before saving; disable to save directly to the default folder. |
| **Folder list display** | Display folders below quick access as a collapsible folder tree or a flat list. |
| **Maximum recent folders** | Number of recently used folders shown in quick access (0–20). Set to 0 to disable recent folders. |
| **On filename conflict** | Auto-rename (`name 1.ext`) or overwrite the existing file. |
| **After saving** | Replace the current tab, open in a new tab, or keep the current tab. |
| **Show ribbon icon** | Add a button in the left ribbon to save the current external file. |
| **Import local attachments** | Detect and copy local attachments referenced in Markdown files. |
| **Attachment location** | Follow vault attachment settings, same folder as note, subfolder under note folder, or a specified folder. |
| **Attachment subfolder name** | Subfolder name when **Attachment location** is set to **Subfolder under note folder** (supports `{{filename}}`). |
| **Attachment folder path** | Vault folder path when **Attachment location** is set to **Specified folder**. |
| **Link rewrite format** | Follow vault link settings or preserve original Markdown/wikilink syntax. |
| **Reuse identical existing attachments** | Reuse an existing attachment at the target path if its contents match. |

## Installation

### Community Plugins

Once published, install **Save External File** directly from **Settings -> Community plugins -> Browse** in Obsidian.

### Manual Installation

1. Download `manifest.json`, `main.js`, and `styles.css` from the latest GitHub release (or build from source with `npm install && npm run build`).
2. Copy those three files into `<your-vault>/.obsidian/plugins/save-external-file/`.
3. Reload plugins and enable **Save External File** in **Settings -> Community plugins**.

## Development

```bash
npm install
npm run dev
npm run typecheck
npm run lint
npm test
npm run build
```

To bump versions for a release:

```bash
npm version patch
```

## License

MIT. See [LICENSE](LICENSE).
