# Changelog

All notable changes to Mythos. Format based on [Keep a Changelog](https://keepachangelog.com/); versions follow [SemVer](https://semver.org/).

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
