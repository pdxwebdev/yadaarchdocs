# YadaCoin Architecture Docs Plugin

A standalone documentation plugin that serves a deep technical architecture
guide at `/archdocs/`.

## Contents

- `site/content/*.md` – Markdown articles with Mermaid diagrams
- `site/vendor/mermaid.min.js`, `site/vendor/marked.min.js` – bundled viewer assets
- `handlers.py` – Tornado static/route handlers
- `__init__.py` – plugin entrypoint exporting `HANDLERS`

## Usage

Install/copy this repository into the node's `plugins/yadaarchdocs` directory. The
node loads `plugins.yadaarchdocs.HANDLERS` and exposes the viewer at:

```text
http://<node-host>:<port>/archdocs/
```

The viewer renders Markdown in the browser and renders fenced `mermaid` blocks
locally (no CDN or network access required).

## Adding A Page

1. Add `NN-name.md` under `site/content/`.
2. Add an entry to `site/content/manifest.json`.
3. Use standard Markdown, tables, JSON/YAML examples, and fenced Mermaid
   diagrams.
