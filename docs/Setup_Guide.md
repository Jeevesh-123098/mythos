# Mythos: Setup and User Guide

Mythos is a private, offline worldbuilding archive. Everything you write is stored in ordinary files on your own computer. There is no account, no cloud and no internet connection needed once it is installed.

## 1. What you need

| Requirement | Detail |
|---|---|
| Computer | Windows 10 or 11 (also works on macOS and Linux) |
| Node.js | Version **22.13 or newer** (the current "LTS" download is fine). This is the only thing to install. |
| Browser | Microsoft Edge (already on Windows), Chrome or Firefox |
| Disk space | About 50 MB for the program, plus whatever your worlds and images use |

You do **not** need Visual Studio, .NET, a database server or any command-line knowledge.

> **A note on the technology.** Your specification documents describe a C#/.NET/WPF desktop program. I could not compile or test Windows-only code in my workspace, so I built Mythos as a local app on Node.js with the same data model (SQLite database per world, full-text search, the same tables and rules). You use it in an app-style window on your desktop. See section 9 for exactly how it differs.

## 2. Install (one time, about 5 minutes)

1. **Install Node.js.** Go to <https://nodejs.org>, download the **LTS** installer and run it, accepting the defaults. (Or, in a terminal: `winget install OpenJS.NodeJS.LTS`.)
2. **Unzip Mythos.** Right-click `Mythos.zip`, choose *Extract All*, and put the folder somewhere permanent, for example `C:\Mythos`.
3. **Check Node.** Open the Start menu, type `cmd`, press Enter, and type `node -v`. It should print `v22.x.x` or higher. Close the window.

## 3. Start Mythos

Double-click **`start.bat`** inside the Mythos folder.

* A black window opens and prints the address (`http://localhost:4747/`).
* Mythos then opens by itself in an app-style window (Microsoft Edge). If it doesn't, open your browser and go to **http://localhost:4747/**.
* **Keep the black window open while you work.** It is the engine. To stop Mythos, close the black window, press Ctrl+C in it, or use **Settings → Quit Mythos**.

On macOS/Linux, run `./start.sh` instead.

Tip: right-click `start.bat` → *Send to → Desktop (create shortcut)* for a one-click launcher.

## 4. Where your data lives

By default in **`Documents\Mythos`**:

```
Documents\Mythos\
  mythos-app.db        your settings and the list of worlds
  Logs\mythos.log      a log file (useful if something goes wrong)
  Worlds\
    My World\
      world.db         everything you wrote
      Assets\          images and attachments
      Backups\         backups of this world (.zip)
      Exports\
```

A world is a self-contained folder. To move a world to another computer, export it (Backup & Restore → Export) or copy the whole world folder and use *Open existing world folder* on the start screen.

To keep data somewhere else, set the environment variable `MYTHOS_DATA` to the folder you want before starting (for example `set MYTHOS_DATA=D:\MyWorlds` in `start.bat`, above the `node` line). To use a different port, set `MYTHOS_PORT`.

## 5. First 10 minutes

1. On the start screen choose **Create a new world**, give it a name and press *Create world*.
2. You land on **Home**. Press **＋ New entry** (or Alt+N), type a title, pick a type (Character, Location, Kingdom…) and press *Create entry*.
3. Write in the editor. Changes **save automatically**; the top bar shows *Saved*.
4. Type **`[[`** and start typing another entry's name to link to it. If the entry doesn't exist yet, choose *Create new entry*. Links keep working even if you rename the target, and every entry shows its **Backlinks** in the right-hand inspector.
5. Use the **inspector** (right side) for type, category, folder, tags, fields, relationships, family, dynasties and event dates.
6. Press **Ctrl+K** any time to jump to anything or run any command.

## 6. What is in the app

| Area | What it does |
|---|---|
| **Home** | Counts, recent and favourite entries; rearrangeable sections |
| **All Entries / Characters / Places…** | List, grid or table; filter by type, category, folder, tag; bulk tag, move, archive, delete |
| **Editor** | Rich text, Markdown source and Preview over one document; images by paste or drag; autosave; crash-recovery drafts |
| **Categories & Folders** | Nested categories and folders, tags (rename, colour, merge), your own entry types |
| **Templates** | Built-in templates for 9 entry types; make your own with sections and typed fields |
| **Search** | Fast full-text search (titles, text, tags, searchable fields) with filters and highlights |
| **Relationships and Graph** | Typed relationships (ally of, ruler of…) with an explorable graph |
| **Family Trees** | Parents, adoption, guardians, marriages; saved layouts; drag to arrange; export SVG/PNG |
| **Dynasties and Succession** | Houses, members, royal titles, lines of rulers, regents, claimants, warnings for overlaps and gaps |
| **Calendars** | Your own months, weekdays, eras, leap rules and intercalary days |
| **Events & Chronicles** | Events with fictional dates, a zoomable timeline, historical periods, ordered chronicles |
| **Maps** | Upload a map image, pin entries on it, pan and zoom |
| **Assets** | Library of images and files with usage tracking and safe delete |
| **Backup & Restore** | Verified backups, automatic backups, export/import of a whole world, restore |
| **Stories** | Write short stories, novels or scripts with the same editor, chapters (or acts and scenes), status, word counts and goals, entries linked with `[[`, script buttons, history, export |
| **AI assistant** | ✨ panel in the entry and story editors (see section 6a) |
| **Species & subspecies** | Subspecies nested under species (tree in the list), characters linked to a species with member lists |
| **Version history** | Earlier versions of any entry or chapter, with a change view and restore |
| **Name Generator** | Names in the style of a culture, based on entries you already have |
| **Settings** | Theme (parchment / night), fonts, autosave, keyboard shortcuts |

**Categories follow the entry type.** Every category lists the entry types it accepts, so a character can be filed under *Characters → Protagonists* but not under *Geography*, while a location can go in *Geography → Town*, *Village*, *Building* and so on. The category pickers (new-entry dialog, entry inspector, bulk Move) only offer categories that fit. Open **Categories & Folders → Applies to…** to change which types a category accepts; subcategories inherit from their parent. Filtering by a category includes its subcategories. Changing an entry's type clears its category if it no longer fits. Worlds created before this version are upgraded automatically (a backup is taken first); your own categories and entries are left as they were.

## 6a. New in this version

### Stories, novels and scripts
Open **Stories** in the sidebar and press **New story**. Pick *short story*, *novel* or *script*. The left column is the outline (chapters, or acts with scenes); drag rows or use the **⋯** menu to move, rename, delete or mark a chapter *draft / revised / final*. The editor is the same one entries use, so typing `[[` links any entry. The right column lists the entries used in the chapter or the whole story, and every entry now shows **Appears in stories** in its inspector. Scripts get quick buttons for scene heading, character, parenthetical, action and transition. Set an optional **word goal** under *Details* to see a progress bar.

### Exporting a story
**Export…** in the story screen makes a **Word** file (real headings, lists, title page, page numbers), a **PDF**, or **Markdown**, for the whole story or only the chapters you tick. PDF is made with Microsoft Edge or Google Chrome already on your computer (no extra install). If neither is found, a print page opens and you choose *Save as PDF*. Set `MYTHOS_BROWSER` to a browser path if you want to force one.

### AI assistant (optional)
Open **Settings → AI settings** and enter any OpenAI-compatible service: *base URL* (for example `https://api.openai.com/v1`, `https://openrouter.ai/api/v1`, or a local `http://localhost:11434/v1` for Ollama / LM Studio), *API key* (not needed for most local models), *model*, *temperature*, *max tokens*. **Test connection** checks it. You can change any of this at any time.
* **System prompt:** the instructions sent with every request are editable on the same screen. **Reset to default** restores the built-in prompt.
* In the editor press **✨ AI** for: continue writing, rewrite or expand a selection (tone options), summarize, suggest names or ideas, draft a template section, draft a whole entry, and a *contradiction check* against linked entries.
* **You choose the context** (selected text, linked entries, relationships, family) and can open **Show exactly what will be sent** before pressing Generate.
* Results appear as a **preview** with Insert, Replace selection, Append, Copy or Discard. The AI never changes your text by itself.
* Privacy: text you send goes to the provider you configured, and your API key is stored on this computer **without encryption**, in the Mythos settings. Use a local model if nothing may leave your computer.

### AI Chat (sidebar → AI section)
A conversation with an assistant that has read your world. On the right, **Memory** chooses what it can see: *all world entries* and the text of *one story, all stories, or none*, with a **memory size** slider (bigger needs a model with a large context window). The panel shows how many entries and chapters fit. **Personality** is an editable text box with **Save** and **Reset to default**. Chats are kept on this computer; **New chat** clears the screen. The memory is sent to your AI provider with each message.

### More room to write
**⛶ Focus mode** (top bar, or Ctrl+Shift+M) hides the menus and tabs; press Esc to leave. In a story, the **«** / **»** buttons collapse the outline and the side panel. The right-hand column disappears by itself on screens that have nothing to show there.

### Subspecies, species members, history, names, website
* On a species entry use **＋ New subspecies…** or **attach an existing species**. Subspecies can nest as deep as you like (loops are blocked). A subspecies shows its parent and the traits inherited from it. The species list is a tree.
* On a character, the **Species** box links them to one or more species or subspecies (add several for a hybrid); the species page lists its **members**, including those of its subspecies.
* **⋯ → Version history** on an entry (or *History…* in a story) shows earlier versions, what changed, and restores one (your current text is kept as a safety copy first).
* **Name Generator** (sidebar) suggests names that fit a culture's style, learned from your existing entries (needs the AI setup above).
* **Backup & Restore → Export as website** builds a .zip you can unzip and open offline, or upload to any web host: one page per entry, working links, images and search. Choose which entry types to include.

## 7. Keyboard shortcuts

| Action | Keys |
|---|---|
| Command palette | Ctrl+K |
| New entry | Ctrl+N or Alt+N |
| New from template | Ctrl+Shift+N or Alt+Shift+N |
| Global search | Ctrl+Shift+F |
| Save now | Ctrl+S |
| Close tab | Ctrl+W or Alt+W |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab, or Ctrl+PageDown / PageUp, or Alt+→ / Alt+← |
| Duplicate entry | Ctrl+D |
| Toggle inspector | Ctrl+Shift+D |
| Bold / italic | Ctrl+B / Ctrl+I |

Some browsers reserve Ctrl+N, Ctrl+W and Ctrl+Tab for themselves. If one of those does nothing in Mythos, use the Alt versions. All shortcuts can be changed in **Settings → Keyboard**.

## 8. Looking after your work

* **Autosave** writes every couple of seconds. If a save ever fails, a red banner appears with a *Retry* button and your text is kept.
* **Backups:** open **Backup & Restore** and press *Create backup*. Mythos also backs up automatically (daily by default, keeping the 10 most recent). Each backup is checked after it is made.
* **Restore** never overwrites silently: you can restore as a *new world* beside the original, or replace the current one (Mythos makes a safety backup first).
* **Moving to a new PC:** export the world, copy the `.zip`, and use *Import world* on the new machine's start screen.
* Back up the `Documents\Mythos` folder with your normal backup tool too. Backups stored inside the same disk don't protect against a dead disk.

## 9. Differences from the written specification

Being direct about what is not identical to the four documents:

* **Platform:** Node.js + SQLite in an Edge/Chrome window instead of C#/.NET 10/WPF. The database design, rules and features follow the Database Design Document; the screens follow the UI/UX Specification (parchment theme, three-panel layout, tabs, inspector, command palette).
* **Editor:** a custom rich-text/Markdown editor instead of TipTap (which can't be downloaded offline here). Markdown is stored as the single body format inside a versioned JSON envelope.
* **Thumbnails:** images are scaled by the display, not pre-generated.
* **Dates of different calendars** are never compared or converted automatically (as the spec requires); the app tells you when they aren't comparable.
* **Not covered by automated tests:** the visual screens were opened and exercised in a headless browser (no console errors), but I could not do long hands-on sessions or test on a real Windows machine. Please report anything that looks off.
* **Installer/signing:** there is no `.msi`/`.exe`; you run `start.bat`.

## 10. Troubleshooting

| Problem | Fix |
|---|---|
| "Node.js is not installed" | Install the LTS from nodejs.org, then double-click `start.bat` again |
| "needs Node.js 22 or newer" | Install the current LTS (older versions don't include the SQLite engine Mythos uses) |
| Browser says "can't connect" | The black window was closed. Run `start.bat` again |
| "already running on port 4747" | Mythos is already open; use the existing window, or set `MYTHOS_PORT` to another number |
| Window doesn't open by itself | Open http://localhost:4747/ in any browser |
| A shortcut does nothing | Use the Alt version or rebind it in Settings |
| "World folder not found" | You moved or renamed it. Choose *Locate folder…* on the world's card |
| World won't open (integrity message) | Restore a backup from Backup & Restore; send `Logs\mythos.log` if you want it investigated |
| PDF export says no browser | Install Edge or Chrome, or use the print window that opens and choose *Save as PDF* |
| AI says it cannot connect | Check the base URL ends in `/v1`, the model name, and that a local server (Ollama / LM Studio) is running; use *Test connection* |
| Something else | Settings → Log viewer shows recent log lines |

## 11. Privacy and safety

Mythos listens only on your own computer (127.0.0.1) and refuses requests from other sites or devices. Nothing is uploaded anywhere unless you set up the optional AI assistant, which sends only the text you choose to the provider you configure (your API key is stored unencrypted on this computer). Anyone with access to your Windows account can read your world files, so use disk encryption (BitLocker) if that matters.

## 12. For developers

```
npm test        # automated tests (data layer, API, backup/restore, calendars, genealogy, stories, export, AI, history)
npm start       # same as start.bat
```
Layout: `server/` (domain, infrastructure, modules), `web/` (UI, no build step), `tests/`. No third-party packages are used.

## Publishing the project on GitHub

The folder is ready to publish: it includes `LICENSE` (MIT), `.gitignore` (keeps your worlds out), `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`, issue/pull-request templates and a CI workflow (`.github/workflows/ci.yml`) that runs the tests on Windows, macOS and Linux.

1. Create an empty repository on github.com (no README/licence — they already exist).
2. In the project folder run:
   ```
   git init -b main
   git add .
   git commit -m "Initial commit"
   git remote add origin https://github.com/YOUR-USERNAME/mythos.git
   git push -u origin main
   ```
3. Replace `YOUR-USERNAME` in `package.json` and `README.md` with your GitHub name, and change the copyright holder in `LICENSE` if you wish.
4. Before pushing, make sure your worlds folder (`~/Documents/Mythos`) is not inside the project folder.
