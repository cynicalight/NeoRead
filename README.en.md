<p align="center">
  <img src="assets/logo/neoread-logo.svg" width="112" alt="NeoRead logo" />
</p>

<h1 align="center">NeoRead</h1>

<p align="center">
  <a href="README.md">简体中文</a> · <b>English</b> · <a href="https://neoread.app/">Website</a> · <a href="https://github.com/cynicalight/NeoRead/releases/latest">Download</a>
</p>

> The name NeoRead is inspired entirely by NeoVim — a tribute to the classic editor slowly drifting further away from me.

A local-first EPUB / PDF reader for long-form books and short-form articles & literature, combining native layout fidelity, side-by-side translation, and source-grounded AI assistance.

<p align="center">
  <img src="website/assets/screenshots/bilingual-reading-ai.webp" alt="NeoRead bilingual reading interface: multi-document tabs and view switcher on top, synced side-by-side original and translation in the center, and source-grounded Agent Q&A on the right" />
</p>

Many tools reduce reading to "upload a file and read a summary," yet actually understanding a book or paper still comes down to comfortable typography, accurate navigation, and your own annotations.

NeoRead keeps your original files, reading progress, annotations, and notes on your machine. Offline reading, full-text search, local OCR for scanned pages, and Markdown note-taking all work without signing in to any AI account. When you want side-by-side translation or deeper follow-up questions, connect your own model provider on demand. In an empty library, click "Try sample documents" to explore the bundled sample book and paper.

## Reading, Bilingual Views, and Annotations

EPUBs and PDFs call for different reading models. EPUB chapters are typeset directly inside the app with continuous scroll or pagination and adjustable font, size, line height, and margins — never flattened into fixed page numbers. PDFs preserve original multi-column layouts, formulas, figures, and internal references, with hover previews and one-click return jumps on inline citations. For foreign-language material, you can switch among **Original, Side-by-side, Reflow, and Translation** views at any time while staying anchored to the same paragraph.

- **Multi-document tabs & layout**: documents open in top-bar [tabs](docs/reading-tabs.md) by default while preserving reading positions and active conversations. The TOC toggle, view switcher, and reader actions sit in the tab bar; sidebar widths and split ratios are remembered automatically across light, dark, paper, and system themes.
- **Local PDF parsing, formulas, and tables**: imported PDFs are parsed offline to extract body text, figures, formulas, and individual bibliography entries, with local OCR for scanned pages and on-demand translation (or automatic translation under a configurable page limit). Formulas convert to LaTeX with equation numbers intact, and table images convert and translate into resizable tables while letting you toggle back to the original image.
- **Read aloud**: turn on the toolbar headphones, then choose a PDF source or translated paragraph to listen from there onward. The current paragraph is highlighted and playback controls sit below the document. You can also read just a PDF or EPUB selection. Use Windows or macOS system voices without an API key, local Piper or Kokoro, Fish Audio, ElevenLabs, or an OpenAI-compatible API. Cloud previews and playback send text to the provider and may incur charges.
- **Steady side-by-side alignment**: EPUB chapters translate on demand with single-paragraph hover retranslation and independent translation font/weight settings. When scrolling the source continuously in EPUB or PDF bilingual mode, the translation stays steady and aligns once scrolling settles.
- **Annotations, figure notes, and export**: add highlights, underlines, question annotations, tags, and draggable/resizable inline PDF cards, or attach dedicated notes to entire **figures, tables, and formulas** (shown as thumbnails in the sidebar and marked on exported PDFs) alongside Markdown notes with pasted screenshots. Annotations are shared between source and translation, and can be batch-exported into original PDFs with bookmarks, Markdown, or image-bundled ZIPs, plus desktop `neoread://` links.

| PDF Reflow | Reading Notes |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/6650744d-fdfa-493b-bb01-7e78c62e8b2b" alt="PDF Reflow" /> | <img src="https://github.com/user-attachments/assets/8381af34-c060-46fa-bd79-1bb2bb08fe47" alt="Markdown Reading Notes" /> |

## Books and Articles

Long-form books and shorter research literature are organized differently. NeoRead separates your collection into **Books** (for long-form ebooks and monographs in EPUB / PDF) and **Articles** (for shorter articles, papers, and academic literature in PDF; see [collection notes (Chinese)](docs/paper-library.md)). Click the sidebar header to switch between them or move documents across spaces. Imported originals are stored read-only, and deleted items go to the trash first so they can be restored before permanent removal.

- **Categories, tags, and multi-view browsing**: organize collections with nested categories (including multi-select adjacent drag-and-drop), batch tag management, smart tag categories, reading status filters, bilingual titles, and table, cover-card, or relation-graph views. Quick search finds both documents and settings items.
- **Metadata lookup, venue rankings, and relation graph**: imported literature automatically fills in authors, year, venue, DOI, arXiv ID, and abstract using a built-in conference full-name/abbreviation catalog, with optional easyScholar journal and conference rankings, file attachments, duplicate detection and merging, two-way related links, and an interactive relation graph.
- **Web capture, migration, and citations**: import by identifier, URL, or title; capture PDFs, metadata, and offline web snapshots from Chrome or Edge with [NeoRead Connector (Chinese)](docs/neoread-connector.md); migrate existing collections in bulk from local [Zotero (Chinese)](docs/zotero-migration.md) or [EndNote (Chinese)](docs/endnote-migration.md); export GB/T 7714, APA, BibTeX, and RIS citations or insert references directly in Word and WPS via the [citation plugin (Chinese)](docs/word-plugin.md).

| Articles | Article Detail |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/c288d52f-eee1-4a8e-bf37-d7c8e49f2f9e" alt="Articles" /> | <img src="https://github.com/user-attachments/assets/553e7b02-bb16-48a3-8c7e-b0bcc17e6ddc" alt="Article Detail" /> |

| Books | Book Detail |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/28f238d3-c223-49c8-8c9b-5309e8e09a03" alt="Books" /> | <img src="https://github.com/user-attachments/assets/5e76feeb-115d-44db-b04f-95cb7a603b09" alt="Book Detail" /> |

## Source-Grounded AI Assistance and Work Mode

AI in NeoRead is a tool for examining the text rather than replacing it. Whether explaining dense sentences, walking through equations, or outlining a chapter, answers carry inline source references — even while streaming, clicking a reference jumps straight back to and highlights the corresponding passage so you can verify it in context. What stays local and what is sent during translation or chat remains explicit throughout (see the [agent streaming contract (Chinese)](docs/agent-streaming-contract.md)).

- **Grounded Q&A & cross-collection search**: supports selection translation and explanation, multi-selection prompts, current chapter/page summaries, and optional [web search (Chinese)](docs/web-search.md). With tool-capable models, the Agent can search and read across both Books and Articles (original text, existing translations, annotations, and text attachments) and import local files or online paper links directly from chat.
- **Multi-session, skills, and Work mode**: run parallel chat sessions in the sidebar, type `/` to invoke saved prompts or attach and create local skills (`SKILL.md`), or switch to **[Work mode (Chinese)](docs/side-chat-sessions.md)** to bind a local workspace folder with `Read-only`, `Workspace write`, or `Full access` permissions, project extensions, and MCP servers.
- **Own accounts & multi-protocol APIs**: sign in with ChatGPT, Claude, or Kimi Code accounts (with copyable authorization links for external browsers), or configure OpenAI (Chat Completions / Responses), Anthropic Messages, and Google Gemini API keys (see [API provider compatibility (Chinese)](docs/api-provider-compatibility.md)), choosing separate models and reasoning levels for chat and translation.
- **Clear data boundaries**: PDFs parse locally on import and send text, captions, and formula/table crops only when translation starts (ordinary figures are not sent by default); EPUBs send only the chapter you translate; chat sends selected passages, retrieved context, and recent turns; Work mode accesses your chosen directory only when explicitly enabled.

| Grounded Citations | Agent Settings |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/c5f659e9-64af-4027-979c-7b58577f61c0" alt="AI answer citations" /> | <img src="website/assets/screenshots/settings-dark.webp" alt="Agent Settings" /> |

## Downloads and Local Data

Desktop installers are available on [neoread.app](https://neoread.app/) and [GitHub Releases](https://github.com/cynicalight/NeoRead/releases/latest) for Apple Silicon and Intel macOS (DMG / update ZIP), Windows x64 (EXE), and Ubuntu / Debian Linux (`.deb`). Release binaries mirror official signed **NeoRead Pro** builds, while this repository hosts the open-source codebase that you can build and run directly (see [packaging and release notes (Chinese)](docs/releasing.md)). The desktop app includes update checks, proxy settings, redacted [diagnostic bundles (Chinese)](docs/diagnostics.md), and the `neoread` CLI for interacting with the running local service ([CLI docs (Chinese)](docs/cli.md)).

All original books and articles are stored as plain files in your local folder, while reading progress, annotations, notes, and conversations live in a SQLite database in the same directory (defaulting on macOS to `~/Library/Application Support/NeoRead/library/` for installed builds, `NeoRead Dev/library/` for `pnpm desktop`, and `.neoread/` at the repo root for `pnpm dev`). You can relocate the data directory under **Settings → Library location** ([migration notes (Chinese)](docs/neoread-migration.md)); to back up, quit the app and copy the entire folder.

## Build from Source

Building locally requires **Node.js 22+, pnpm 10.30.3, and Go 1.26.5+**.

```sh
git clone https://github.com/cynicalight/NeoRead.git
cd NeoRead
pnpm install
pnpm desktop
```

`pnpm desktop` builds the app and opens the desktop window (the local service listens only on a random loopback port and exits when the window closes; if the Electron binary failed to download during install, run `node apps/desktop/node_modules/electron/install.js` and try again). The first build or dev command automatically downloads a ~67 MB local layout model and the PDF rendering component for your platform; for offline builds, point `NEOREAD_BUILD_LAYOUT_MODEL` and `NEOREAD_BUILD_PDFIUM` to local copies.

Common commands for development and checks:

```sh
pnpm dev           # Start the local service and hot-reloading UI (open the full URL with the token printed in the terminal)
pnpm typecheck     # TypeScript type checking
pnpm test          # Run frontend and backend tests
pnpm build         # Build the desktop app, server, web UI, and browser extension
```

Repository layout:

```text
apps/
├── desktop/       # Electron desktop window and lifecycle
├── web/           # React reading UI and Books / Articles views
├── server/        # Go local service and neoread CLI
├── processor/     # Local PDF rendering, layout analysis, and OCR
├── agent/         # Built-in reading assistant Agent runtime
├── connector/     # NeoRead Connector browser extension (Chrome / Edge)
└── cite-plugins/  # Word / WPS citation plugin
packages/
├── ui/            # UI primitives
├── neoread-core/  # Core definitions for documents, locations, TOC, and annotations
└── api-client/    # Local API types and client
docs/              # Feature notes, API docs, and roadmap
website/           # Static project website and README screenshots
assets/            # App icons and community QR code
```

**Current limitations**: NeoRead currently targets DRM-free EPUBs and PDFs with horizontal, left-to-right text. Password-protected PDFs, a PDF page-thumbnail sidebar, background library-wide PDF full-text indexing, dedicated Ollama integration, and reading statistics are not yet supported; complex cross-page PDF selections do not create highlights yet. Fixed-layout EPUBs, vertical text, right-to-left layouts, and complex footnotes are still being refined against more real-world books. See the [roadmap (Chinese)](docs/roadmap.md) for upcoming work.

## Performance

Scientific and biomedical papers often contain pages packed with tens of thousands of semi-transparent scatter points or layered vector graphics, which can stall for several seconds in many PDF readers. NeoRead applies targeted rendering patches to PDF.js (see [`scripts/pdfjs-patches` (Chinese)](scripts/pdfjs-patches/README.md)) to eliminate bottlenecks on dense vector-figure pages.

Across 3 figure-heavy biology papers compared head-to-head against the PDF.js engine bundled in Zotero 10.0.9, **NeoRead cuts total whole-document rendering time from 9.20 s down to 3.90 s (58% less time, ~2.4× faster)**, and drops the slowest single figure page from **3.23 s down to 0.53 s**:

| Test Paper | Zotero 10.0.9 (Full Doc) | NeoRead (Full Doc) | Full-Doc Speedup | Slowest Single Page (Zotero → NeoRead) |
| --- | --- | --- | --- | --- |
| *Nature Neuroscience* (35 pp.) | 4.24 s | **1.12 s** | **74% less time** (~3.8× speed) | 3.23 s → **0.53 s** (84% less time) |
| *Science* (17 pp.) | 1.79 s | **1.60 s** | **11% less time** | 0.99 s → **0.82 s** (17% less time) |
| *Molecular Cell* (29 pp.) | 3.17 s | **1.18 s** | **63% less time** (~2.7× speed) | 2.62 s → **0.68 s** (74% less time) |
| **Total (81 pp.)** | 9.20 s | **3.90 s** | **58% less time** (~2.4× speed) | — |

Plain text pages render in ~16 ms in both engines; the gap comes from pages with dense semi-transparent vector scatter plots. Unpatched upstream PDF.js 6.3.289 takes 41.4 s in total across the same 3 papers, confirming that the speedup comes from NeoRead's rendering patches rather than a version bump alone.

Measured on Apple M3 Pro (Electron 44 / Chromium 152, 100% zoom, 2× Retina display), taking the per-page median over 5 rounds. Both PDF.js builds are benchmarked side by side in the same Chromium environment to isolate raw page drawing (desktop Zotero runs on Gecko/Firefox, and reader-level zoom caching and scheduling in NeoRead are excluded here). To reproduce locally:

```sh
unzip -q /Applications/Zotero.app/Contents/Resources/app/omni.ja 'resource/reader/pdf/*' -d zotero
pnpm bench:pdf-engine --pdf paper.pdf --rounds 5 \
  --engine zotero=zotero/resource/reader/pdf \
  --engine neoread=apps/web/node_modules/pdfjs-dist
```

## Star History

<a href="https://www.star-history.com/?repos=cynicalight%2FNeoRead&amp;type=date&amp;legend=top-left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=cynicalight/NeoRead&amp;type=date&amp;legend=top-left&amp;theme=dark" />
    <img src="https://api.star-history.com/svg?repos=cynicalight/NeoRead&amp;type=date&amp;legend=top-left" alt="NeoRead GitHub star history" />
  </picture>
</a>

## Acknowledgments

Thanks to [Readium](https://github.com/readium), [PDF.js](https://github.com/mozilla/pdf.js), [shadcn/ui](https://github.com/shadcn-ui/ui), and [Base UI](https://github.com/mui/base-ui). The shadcn components live in `packages/ui` under [packages/ui/LICENSE.md](packages/ui/LICENSE.md). See [third-party sources (Chinese)](docs/sources.md) for further attribution.

[Project scope](docs/spec.md) · [Roadmap](docs/roadmap.md) · [OpenAPI](docs/openapi.yaml) · [Verification notes](docs/verification.md)

## Community

Join the group to chat, share feedback, nudge us for updates, and follow the latest news.

WeChat group:
<img width="360" alt="NeoRead WeChat group QR code" src="assets/community/wechat-group.png" />

---

> Today's world is filled with the noise and anxiety of AI. I see technology behind me and history before my eyes. Models, propelled by capital and politics, sweep history along and relentlessly crush yesterday. Even if everything else is destroyed, reading can never be replaced. You cannot ask an AI to savor a novel and pass the feeling of reading on to you, because reading is a private act—or rather, an act between one human being and another. Reading is communion, a meeting of human minds. It is the last thing that belongs to humanity.
