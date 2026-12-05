<p align="center">
  <img src="assets/logo/neoread-logo.svg" width="112" alt="NeoRead logo" />
</p>

<h1 align="center">NeoRead</h1>

<p align="center">
  <a href="README.md">简体中文</a> · <b>English</b> · <a href="https://neoread.app/">Website</a> · <a href="https://github.com/cynicalight/NeoRead/releases/latest">Download</a>
</p>

> The name NeoRead is inspired entirely by NeoVim — a tribute to the classic editor slowly drifting further away from me.

<p align="center">
  A local-first EPUB / PDF reader built for reading itself — crafting the finest PDF and EPUB reading experience, with source-grounded AI assistance when you want it.
</p>

<p align="center">
  <img src="website/assets/screenshots/bilingual-reading-ai.webp" alt="NeoRead bilingual reading interface: multi-document tabs and view switcher on top, synced side-by-side original and translation in the center, and source-grounded Agent Q&A on the right" />
</p>

NeoRead focuses on books and academic papers, refining typography, navigation, annotations, notes, and side-by-side translation so reading feels effortless. Your files, reading progress, annotations, and notes stay on your machine. AI is strictly optional, powered by a resident built-in Pi runtime that connects to ChatGPT, Claude, or Kimi Code accounts as well as OpenAI, Anthropic, and Google Gemini API keys.

Learn more at [neoread.app](https://neoread.app/). New [stable GitHub releases](https://github.com/cynicalight/NeoRead/releases/latest) mirror official signed **NeoRead Pro** installers (Apple Silicon and Intel macOS DMG / in-app update ZIP, Windows x64 EXE, and Ubuntu / Debian x64 `.deb`; actual assets vary by release). Those binaries are not built from this repository; this repository hosts the public source code, which you can build and run directly. See the [packaging and release guide (Chinese)](docs/releasing.md) for upgrade rules from older open-source versions.

## Built for Reading Itself

Each format keeps the reading model that fits its typography — EPUB is never flattened into PDF page numbers, and PDF layouts stay intact:

| Capability | EPUB | PDF |
| --- | --- | --- |
| Reader engine | Sanitized chapter rendering with Readium Go Toolkit | PDF.js original rendering + native PDFium & local layout analysis |
| Navigation | Nested TOC, chapter jumps, intra- and cross-chapter links | Outline TOC, page jumps, hover preview & back-jump for internal references |
| Layout & views | Continuous scroll / paginated, Original / Side-by-side / Reflow / Translation views, typography controls | Zoom & viewport restore, paragraph-aligned Original / Side-by-side / Reflow / Translation views |
| Translation & OCR | Per-chapter on-demand translation & paragraph retranslation with synced view | Local layout model + local OCR, on-demand text/caption translation, numbered formula-to-LaTeX, table conversion, per-entry bibliography parsing |
| Search | SQLite FTS5 with literal substring matching | Per-page text search (including local OCR text layers) |
| Locations & annotations | Chapter resource, stable block ID, character range, and figure notes | Page number, normalized selection rectangles, inline cards, and figure/table/formula notes |

**Reading and annotations**

- **Rounded trays & multi-document tabs**: the library and reader sit in unified rounded trays with smooth transitions; documents open in top-bar tabs by default while preserving reading positions and conversations ([tab guide (Chinese)](docs/reading-tabs.md)). The TOC toggle, Original / Side-by-side / Reflow / Translation switcher, and reader actions live in the tab bar, with pane widths and split ratios remembered per library. Light, dark, paper, and system themes.
- **Deep PDF reading**: native PDFium and a bundled local layout model extract text, figures, formulas, and individual bibliography entries offline, paired with local OCR for scanned PDFs (macOS system OCR / Paddle). Imported papers parse locally first and translate on demand (or automatically under a configurable page limit). Formulas convert to LaTeX with equation numbers preserved, tables convert and translate with resizable columns, and translation view can toggle original formula/table images. In bilingual mode, scrolling the source keeps the translation steady until scrolling settles.
- **Fluid EPUB reading**: continuous scroll or paginated reading inside the app, chapter-scoped translation controls with hover-capsule paragraph retranslation, sentence-level hover sync across source and translation, and independent translation typography controls.
- **Annotations, figure notes, and export**: highlights, underlines, question annotations, annotation tags, draggable/resizable inline PDF cards, dedicated **figure/table/formula notes** (shown with thumbnails in the sidebar and corner marks in exported PDFs), and Markdown notes with pasted images. Annotations sync across source and translation and export via a unified dialog to annotated original/translated PDFs (including batch export), Markdown, or image-bundled ZIP, plus desktop `neoread://` links.

| PDF Reflow | Paper Notes |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/6650744d-fdfa-493b-bb01-7e78c62e8b2b" alt="PDF Reflow" /> | <img src="https://github.com/user-attachments/assets/8381af34-c060-46fa-bd79-1bb2bb08fe47" alt="Paper Markdown Notes" /> |

**Book and paper libraries**

- **Separate dual libraries**: manage books (EPUB / PDF) and papers (PDF) separately, click the sidebar title to switch, and move documents across libraries; supports nested categories (with multi-select adjacent drag-and-drop), batch tag management and smart tag categories, table/card/graph views, bilingual titles, reading statuses, quick search (including direct settings jumps), read-only original file protection, and trash recovery.
- **Paper metadata, rankings, and graph**: automatic metadata lookup (authors, year, venue, DOI, arXiv, abstract) with a built-in conference full-name/abbreviation catalog; optional easyScholar venue rankings; paper attachments, duplicate detection and merging, two-way related papers, and an interactive relation graph. See [paper library notes (Chinese)](docs/paper-library.md).
- **Capture, migration, and citations**: import by identifier, URL, or title; capture PDFs, metadata, and offline snapshots from Chrome or Edge with [NeoRead Connector (Chinese)](docs/neoread-connector.md); migrate from local [Zotero (Chinese)](docs/zotero-migration.md) or [EndNote (Chinese)](docs/endnote-migration.md); export GB/T 7714, APA, BibTeX, and RIS citations or cite directly in Word and WPS with the [citation plugin (Chinese)](docs/word-plugin.md).

| Paper Library | Paper Detail |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/c288d52f-eee1-4a8e-bf37-d7c8e49f2f9e" alt="Paper Library" /> | <img src="https://github.com/user-attachments/assets/553e7b02-bb16-48a3-8c7e-b0bcc17e6ddc" alt="Paper Detail" /> |
| Book Library | Book Detail |
| <img src="https://github.com/user-attachments/assets/28f238d3-c223-49c8-8c9b-5309e8e09a03" alt="Book Library" /> | <img src="https://github.com/user-attachments/assets/5e76feeb-115d-44db-b04f-95cb7a603b09" alt="Book Detail" /> |

**Source-grounded AI assistance (optional)**

- **Anchored to the text & library-wide**: selection translation and explanation, multi-selection quoting, chapter/page summaries, and optional [web search (Chinese)](docs/web-search.md). Tool-capable models can **search and read across your local libraries** (original text, existing translations, annotations, and paper text attachments) or import local files and online paper links directly from chat. Both tool cards and answer citations carry verified jump links that highlight the exact source passage — even while streaming.
- **Multi-session, skills, and Work mode**: run parallel chat sessions in the sidebar, use `/` slash commands for saved prompts and local `SKILL.md` skills (including drafting new skills), or switch a session to **Work mode** with a bound local workspace, three permission tiers (read-only / workspace-write / full access), Pi extensions, MCP servers, and interleaved reasoning/tool execution timelines ([side-chat & Work docs (Chinese)](docs/side-chat-sessions.md)).
- **Flexible providers**: sign in to ChatGPT, Claude, or Kimi Code (with copyable authorization links), or configure OpenAI (Chat Completions / Responses), Anthropic Messages, or Google Gemini API keys. Pick separate models and reasoning levels for chat and translation.

| Grounded Citations | Agent Settings |
| --- | --- |
| <img src="https://github.com/user-attachments/assets/c5f659e9-64af-4027-979c-7b58577f61c0" alt="AI answer citations" /> | <img src="website/assets/screenshots/settings-dark.webp" alt="Agent Settings" /> |

**Desktop & CLI**

- **Updates & diagnostics**: in-app update checks and downloads, system/manual proxy configuration, and redacted [diagnostic bundles (Chinese)](docs/diagnostics.md).
- **Command-line client**: includes the `neoread` CLI to interact with the running local service ([CLI docs (Chinese)](docs/cli.md)).

In an empty library, click "Try sample documents" to load the bundled 3-chapter EPUB and 2-page PDF.

## Quick start

Requires **Node.js 22+, pnpm 10.30.3, and Go 1.26.5+**.

```sh
git clone https://github.com/cynicalight/NeoRead.git
cd NeoRead
pnpm install
pnpm desktop
```

`pnpm desktop` builds the Go service, web UI, and Electron app, then opens the desktop window. The local API listens on a random loopback port and shuts down with the app.

If Electron's binary fails to download during install, run:

```sh
node apps/desktop/node_modules/electron/install.js
```

## AI usage and privacy boundaries

AI is optional. Local reading, search, OCR, and annotations work without any AI account.

- **Account connections**: open **Settings → Agent** and connect ChatGPT, Claude, or Kimi Code via browser authorization (authorization URLs can be copied to another browser) or device code; available models follow your account probe results.
- **API keys**: configure endpoint URL, API key, and model with automatic protocol detection or explicit OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, or Google Gemini mode. Keys stay on the local backend. See [API provider compatibility (Chinese)](docs/api-provider-compatibility.md).
- **Local models**: a ~67 MB layout model and ~8 MB native PDFium library are bundled for offline PDF rendering, layout extraction, and figure detection — no Python required. Without an active Agent, reading, local OCR, and figure previews still work normally.
- **What leaves your machine**: PDFs are parsed locally on import; text, captions, and formula/table crops are sent only when you start translation or enable auto-translation (ordinary figures are not sent by default). EPUB chapters are sent only when you trigger chapter translation. Chat requests include your selection, title/abstract, retrieved library passages, and recent turns; Work mode accesses your chosen workspace folder only when explicitly enabled. Resident Pi workers stay isolated in private temporary directories by default; see the [agent streaming contract (Chinese)](docs/agent-streaming-contract.md).

## Local data

Original files live on the filesystem; document metadata, reading progress, annotations, conversations, and full-text search indexes live in SQLite. This repository has no built-in cloud sync.

| Mode | Default data directory |
| --- | --- |
| Installed desktop app | Electron `userData/library/` (macOS: `~/Library/Application Support/NeoRead/library/`) |
| Unpackaged desktop (`pnpm desktop`) | macOS: `~/Library/Application Support/NeoRead Dev/library/` |
| Browser dev mode (`pnpm dev`) | `.neoread/` at the repo root |

You can relocate the library in **Settings → Library location** (paths cannot contain `?`); custom locations are stored in `userData/library-location.json`. See [migration notes (Chinese)](docs/neoread-migration.md) for automatic migration from legacy Reader libraries.

```text
library/
├── neoread.sqlite       # Metadata, reading state, chats, settings, and FTS index
├── books/               # EPUB / book PDF originals
├── papers/              # Paper PDF originals
├── cache/               # EPUB assets; PDF analysis Markdown, images, and parsed output
└── ai-work/             # Private Pi worker directory (shared Work assets live in pi-work/)
```

Close the app before backing up the data directory. The local API uses a per-launch random token and validates Host / Origin headers; EPUB imports sanitize active content while leaving original files untouched.

## Development & architecture

Start the Go service and Vite dev server with hot reload:

```sh
pnpm dev
```

Open the full `http://127.0.0.1:5173/#token=…` URL printed in the terminal (do not share URLs containing the token). Set `NEOREAD_DEV_CONNECTOR=1` or `NEOREAD_DEV_PROTOCOL=1` to enable the connector port or `neoread://` protocol in development.

The first `pnpm dev`, `pnpm desktop`, or `pnpm build` downloads the pinned ~67 MB layout model into `apps/processor/models/` and the platform's native PDFium library into `apps/processor/pdfium/` (both gitignored). For offline builds, set `NEOREAD_BUILD_LAYOUT_MODEL` and `NEOREAD_BUILD_PDFIUM` to the absolute paths of local copies.

```sh
pnpm typecheck     # TypeScript type checking
pnpm test          # Go integration tests and Vitest
pnpm build         # Build Agent, Processor, Go, Web, Electron, and Connector
pnpm api:generate  # Regenerate client types from OpenAPI
```

The frontend uses React, TypeScript, Vite, Tailwind CSS, shadcn/ui (Base UI), and Zustand. Electron manages windows, updates, and service lifecycle. Go manages local storage, SQLite, search, and AI orchestration. PDF page rendering and layout analysis run locally in Node via native PDFium and ONNX Runtime.

```text
apps/
├── desktop/       # Electron main / preload
├── web/           # React UI, PDF.js, and EPUB reader adapters
├── server/        # Go local server and neoread CLI
├── processor/     # Native PDFium rendering, PDF layout analysis, local model, and OCR
├── agent/         # Built-in Pi runtime and worker
├── connector/     # NeoRead Connector browser extension
└── cite-plugins/  # Word citation plugin
packages/
├── ui/            # shadcn/ui + Base UI components
├── neoread-core/  # Document, Location, TOC, Annotation, ReaderAdapter
└── api-client/    # OpenAPI types and API client
docs/              # Specs, roadmap, API contract, and verification notes
website/           # Static project website and README screenshots
assets/            # Logo sources and app icons
```

## Current limitations

Currently focused on DRM-free, horizontal left-to-right reflowable EPUBs and PDFs. Password-protected PDF input, a PDF page-thumbnail sidebar, background library-wide PDF full-text indexing, dedicated Ollama integration, and reading statistics are not yet supported; complex cross-page PDF selections do not create highlights. Fixed-layout EPUBs, vertical text, RTL, and complex footnotes still need more real-world testing.

See the [roadmap (Chinese)](docs/roadmap.md) for upcoming work.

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

---

> Today's world is filled with the noise and anxiety of AI. I see technology behind me and history before my eyes. Models, propelled by capital and politics, sweep history along and relentlessly crush yesterday. Even if everything else is destroyed, reading can never be replaced. You cannot ask an AI to savor a novel and pass the feeling of reading on to you, because reading is a private act—or rather, an act between one human being and another. Reading is communion, a meeting of human minds. It is the last thing that belongs to humanity.
