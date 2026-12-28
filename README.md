# Mythos

**A private, offline archive for fantasy worldbuilding.** Characters, places, kingdoms, species, family trees, dynasties, calendars, timelines, maps and the stories you write with them live in one folder on your own computer. No account, no cloud, no telemetry.

![license](https://img.shields.io/badge/license-MIT-blue) ![node](https://img.shields.io/badge/node-%3E%3D22.13-green) ![deps](https://img.shields.io/badge/dependencies-0-brightgreen)

## Features
- **Entries** with templates, custom fields, tags, `[[links]]`, backlinks, favourites, archive and **version history**
- **Categories with subcategories, based on entry type** — Geography → Nation, Kingdom, Town, Village, Building…; a character can't be filed under Geography. Fully editable
- **Relationships and graph**, **family trees**, **dynasties and succession**, **species with subspecies** (hybrid characters supported)
- **Calendars, events and timelines**, **maps** with pins
- **Stories** — stories, novels and scripts written in the same editor, linked to your entries; export to **Markdown, Word (.docx) and PDF**
- **Story planning board** — arrange novel chapters, volumes or script scenes, track character viewpoints and plot threads, and compare manuscript order with a story timeline
- **AI writing assistant and AI Chat** (optional) — any OpenAI-compatible API, editable system prompt and personality, you control exactly what context is sent
- **Eight themes**, eight accent colours and separate writing / heading / interface fonts (bundled, works offline)
- **Import** from Markdown, Word, HTML, CSV, JSON or an Obsidian vault — as entries or as a story
- **Consistency check** that spots impossible dates, duplicate names and unlinked mentions
- **Name generator**, **full-text search**, **backup/restore**
- **static website export** of your world
- **Runs entirely locally**: bound to `127.0.0.1`, per-launch token
- **zero npm dependencies** - as of now

## Quick start
Requires [Node.js](https://nodejs.org) **22.13 or newer**.

```
git clone https://github.com/Jeevesh-123098/mythos.git
cd mythos
npm start            # or double-click start.bat (Windows) / run ./start.sh (macOS, Linux)
```
On Windows you can also install Node.js, then just double-click `start.bat`. Mythos opens in its own window (Edge or Chrome) at `http://127.0.0.1:4747`; if no window opens, visit that address in any browser. Worlds are stored in `~/Documents/Mythos` (set `MYTHOS_DATA` to change it).

| Variable | Meaning |
|---|---|
| `MYTHOS_DATA` | where worlds are stored |
| `MYTHOS_PORT` | port (default 4747) |
| `MYTHOS_NO_OPEN=1` | don't open a window automatically |

## Planning a story
Short stories open directly as one document. Novels use chapters alone or volumes containing chapters. Scripts use acts and scenes. Choose the structure when creating or importing a manuscript, or use **Details** to change it.

In novels and scripts, choose **Planning board** above the outline. Use **Plan** on a card to set status, viewpoint, location, date, plot threads, objective, conflict and outcome. Separate threads with commas. **Write** opens that section.

Drag a volume or act to move its children with it. Drop a chapter onto a volume or a scene onto an act to move it there. Clear filters before rearranging cards. The **Timeline** sorts by optional story day, with negative numbers for flashbacks and undated cards last. The date label can use any calendar. Timeline order leaves manuscript order unchanged.

On first opening an older world, Mythos backs up its database in the world's Backups folder. It merges multi-section short stories in reading order, preserving section titles as headings. Old section snapshots appear in History with a “Before merge” label. Restoring one replaces the whole document with that section. Nested novels keep their existing titles and text as volumes and chapters.

## MCP integration
Connect an AI client to browse and edit lore, relationships and manuscripts. See the [MCP setup guide](MCP.md) for single-world access and the optional sample world.

## Development
```
npm test             # integration tests, ~10 s, no install step
```
See [CONTRIBUTING.md](CONTRIBUTING.md) for the project layout and conventions, [CHANGELOG.md](CHANGELOG.md) for history and [SECURITY.md](SECURITY.md) for the security model.

Each world is a folder containing a SQLite database (`world.db`), so your data is yours: back it up like any folder. Schema upgrades are automatic and take a backup first.

## Privacy
Built-in AI sends context to the endpoint you configure. Your AI key is stored unencrypted in the local settings database. If you connect an external MCP client, it can independently share world data with its model provider.

## License
[MIT](LICENSE)
