# Changelog

All notable changes to Mythos. Format based on [Keep a Changelog](https://keepachangelog.com/); versions follow [SemVer](https://semver.org/).

## [1.7.1]
### Changed
- Short stories now open and export as one document. Novels support chapters or volumes with chapters. Only scripts use acts and scenes. The editor, planning board, import and MCP tools follow these choices.
- Schema 7 merges existing short story sections under headings in reading order after a database backup. Nested novels retain their text and hierarchy as volumes and chapters.

## [1.7.0]
### Added
- **Story planning board**. Open a story and choose **Planning board** above the outline. Arrange chapters, acts and scenes on the corkboard, track POV, location, objectives, conflicts and outcomes, and filter by writing status or colour-coded plot thread.
- **Story timeline**. Give each card a fictional date and an optional numbered story day. Timeline order leaves manuscript order intact. Existing worlds are backed up before upgrading to schema 6.
- Local MCP server for lore, relationships and stories, with optional single-world access and a sample world, The Borrowed Rooms.
- Story import can turn two heading levels into chapters or acts and their scenes. Review the outline, change levels, reorder sections or split text at the cursor before creating the story.

### Fixed
- Dragging chapters in the outline keeps their scenes together. Incomplete orders and duplicate sections are rejected.

## [1.6.0]
### Added
- **World Book** (Library → World Book). Compile your entries into one printable book as **Word**, **PDF** or **Markdown**: title page, table of contents, entries grouped by type or as one A–Z list, a fact sheet for each entry (type, category, custom fields, tags), optional relationships and cover images. Choose whole types or individual entries; archived entries are optional and Inbox quick notes are never included. In the PDF, links between entries are clickable and pages are numbered. If Edge/Chrome isn't available for the PDF, a print page opens instead.

## [1.5.0]
### Added
- **Quick notes.** Press **Alt+Q** (or the **📝 Note** button in the top bar, or the command palette) to jot something down without choosing a type. It is saved as a plain *Quick note* in the new **Inbox** (Lore section of the sidebar, with a count). Ctrl+Enter saves, Ctrl+Shift+Enter saves and opens it. The first line becomes the title if you don't type one.
- **Turn into an entry.** Open a note and press the button at the top: pick a type, optionally a template (its headings and default fields are added, your text is kept) and a category. The note leaves the Inbox and becomes a normal entry.
- Existing worlds gain the Quick note type automatically (schema v5; a backup is made first). Notes are skipped by the Consistency Check and can't be given a category.

### Fixed
- A recovered-draft banner could appear on an entry right after saving it.

## [1.4.0]
### Added
- **Consistency Check** (Library). Reports things that don't add up, using rules on your own data (no AI, nothing leaves your computer): a parent not older than their child, someone taking part in an event or ruling before they were born, a deceased character still ruling, two current rulers of one title, a founder born after their dynasty, duplicate or near-identical names, categories that no longer fit the entry type, empty entries, and entries that mention another entry by name without linking it. Findings can be ignored (and restored); category mismatches can be fixed in one click. It never changes anything on its own.

## [1.3.0]
### Added
- **Import** (Library → Import). Bring in Markdown, plain text, Word (.docx), HTML, CSV/TSV, JSON, or a zip of those (such as an Obsidian vault), or paste text. Import as **entries** or as a **story** (each part becomes a chapter). Documents can be kept whole or split at #/##/### headings.
- Rule-based sorting only (no AI): entry type, category and tags come from front matter, folder names or CSV columns, and you review and edit everything before it is saved. Existing titles are flagged (skip, rename or import anyway). `[[Wiki links]]` between imported notes become real Mythos links.

## [1.2.0]
### Added
- **Six new themes:** Vellum, Sepia and Plain paper (high contrast) in light; Slate, Midnight and Hearth in dark — alongside Parchment and Night ink. A swatch picker in Settings shows them all.
- **Accent colours:** Theme default, Gold, Forest green, Burgundy, Indigo, Teal, Plum, Rust (each tuned for light and dark themes).
- **Fonts:** separate Writing, Heading and Interface font pickers — Lora, Crimson Text, Cardo, Gelasio, Source Sans 3, DM Sans, Times New Roman (from your system) and System default. Open-licence fonts are bundled in `web/fonts` (SIL OFL), so everything works offline. Line spacing option for the writing area.
- The default heading font is now Cardo (was a fantasy-style display face), and the interface font Source Sans 3.

## [1.1.1]
### Fixed
- Focus mode showed a blank screen. It now hides menus and puts the cursor in the open entry or story; with nothing to write in, it asks what to write (recent stories/entries, or a new entry). Also fixes the main column collapsing when both side panels are hidden.

## [1.1.0]
### Added
- **Category overhaul.** Every default category now has subcategories (Geography → Nation, Kingdom, Town, Village, Building…, and similar for Characters, Politics & Power, Culture & Religion, History, Magic & Lore). Two new default categories: Life & Creatures and Items & Equipment.
- **Categories follow entry type.** Each category lists the entry types it applies to; a character can no longer be filed under Geography. Pickers only offer categories that fit, and the server enforces it. Subcategories inherit from their parent. Edit with *Categories & Folders → Applies to…*.
- Filtering by a category includes its subcategories; counts show "here / including sub".
- Existing worlds upgrade automatically (schema v4, with a pre-migration backup); nothing you created is changed or removed.
- GitHub project files: LICENSE, CI workflow, contributing guide, security policy, issue/PR templates.

## [1.0.0]
- Local-first worldbuilding archive: entries, templates, relationships, family trees, dynasties and succession, calendars and timelines, maps, assets, search, backup/restore.
- Stories (story/novel/script) with Markdown, Word and PDF export; AI writing assistant and AI Chat (any OpenAI-compatible API); subspecies; multi-species characters; version history; name generator; static website export.
