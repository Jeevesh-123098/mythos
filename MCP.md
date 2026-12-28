# Mythos for AI clients

Mythos includes a [stdio MCP server](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports). The client launches Node directly. No browser, API key, package install or listening port is needed. Use Node 22.13 or newer.

## Connect a client

Use an absolute path to server/mcp.js. For example, from the repository in PowerShell, register a read-only connection with Codex.

```powershell
codex mcp add mythos -- node --disable-warning=ExperimentalWarning (Resolve-Path server/mcp.js).Path
```

For clients with JSON configuration, adapt this example.

```json
{
  "mcpServers": {
    "mythos": {
      "command": "node",
      "args": ["--disable-warning=ExperimentalWarning", "/absolute/path/to/Mythos/server/mcp.js"]
    }
  }
}
```

Use the same MYTHOS_DATA environment variable as the desktop app if you changed the library folder. Reconnect the client after changing settings. Ask it to list worlds and IDs. To limit access, append the following arguments after the script path.

| Arguments | Access |
|---|---|
| none | Read all registered worlds |
| --world UUID | Read one world |
| --world UUID --write | Read and edit one world |
| --write | Read and edit all registered worlds |
| --write --create | Also allow creating new worlds |

Replace UUID with the actual world ID. The server disables world creation when scoped. To remove the Codex connection run `codex mcp remove mythos`.

## What to ask

- “Find every mention of Nell and show me who she knows.”
- “Create three linked locations using [[Title]] links, then check for unresolved names.”
- “Draft a novel with two volumes and three chapters. Read it back and check the outline.”

Use list_entries, search and get_entry for lore. Use relationship_types before create_relationship. Use list_stories, get_story and get_chapter for manuscripts. create_entries and create_story resolve links by title. A short story has one document. For a novel, omit volumes for flat chapters or set volumes=true and nested=true on chapters beneath each volume. For scripts use scene=true beneath each act. add_chapter accepts a parentId for chapters inside volumes or scenes inside acts. save_entry and save_chapter replace the full Markdown body using document.version as baseVersion. On conflict, read again and reconcile changes before retrying.

## Privacy and editing

The connected AI client can send tool results to its model provider independently of Mythos's built-in AI settings. Only connect trusted clients. Keep tool approvals enabled and use the narrowest scope you need. There are no delete, arbitrary SQL, settings or filesystem tools.

Read-only mode disables content editing tools. Opening a world still runs normal Mythos maintenance, including migrations, indexing and recent-world updates. Save pending edits before switching to the AI client. Reload open views after changes. Avoid restoring or moving a world during a call.

## Sample world

Run `node scripts/demo.js` from the repository to create a fresh copy of **The Borrowed Rooms** in your library. Each run creates a separate world. The script acts as an MCP client and verifies the saved manuscript and relationships. Open **Stories → A Good Coat** to begin.
