# OpenCode Agents

[Español](README.es.md)

Create [OpenCode](https://opencode.ai) agents from Obsidian, give them reusable context from your notes, and see what fills their context window before you send a message. Includes a chat panel that works on your vault.

![The page of an agent called “gardener”: its instructions, and next to them each layer the model receives with its size](docs/images/en/agents.png)

## Features

### Agents

- Create, edit, duplicate and delete agents without opening hidden folders: vault agents (`.opencode/agents/`) and global ones (`~/.config/opencode/agents/`).
- Set the model, instructions, where the agent appears, and its permissions to edit files, run commands and browse the web.
- Comments, unknown fields and custom permission rules in an agent's file are kept.
- Group agents with labels.

### Context stack

Each agent's page shows what the model receives when a session starts, layer by layer and with its approximate size: vault rules (`AGENTS.md`), agent instructions and contexts. It compares the total with the model's context window.

### Contexts

A context is a regular note with an instruction and links to other notes. Assign it to an agent and the plugin sends the full content of those notes whenever a chat session starts with that agent.

```markdown
---
opencode: context
---
## Instruction
Project status and decisions. Don't reverse decisions without asking.

## Included notes
- [[Projects/Garden/Plan]]
- [[Projects/Garden/Decisions]]
```

Spanish notes work too: `opencode: contexto`, `## Instrucción` and `## Notas incluidas`.

### Tools

See MCP servers, skills, slash commands and saved permissions. Connect or disconnect MCP servers and revoke permissions.

### Links between notes

Agents can ask Obsidian how your notes are connected, with the same index that draws the graph view. There is nothing to set up. Try asking:

- Which notes link to this one?
- Which notes mention it without linking to it?
- How are these two notes connected?
- Which notes have no links to them, and which links are broken?

The answers are lists of notes, so the agent only reads the ones it needs. You can turn this off in the settings.

### Chat

- Several chats at once, one per panel, with a manager to search, rename and delete them.
- Attach the active note, a selection or images. Type `@` to mention a note and `/` to run a command. An attached note offers to add the notes it links to as well (up to 20, the most linked first).
- Approve or reject actions when OpenCode asks for permission.
- Insert a reply into the active note or save it as a new one, or export the whole chat as a note.
- Fork a chat to try another direction without losing the original, from the start or from any of your messages. To change a message and send it again, the plugin opens a copy up to that message, so the original stays as it was.
- Summarize a long chat when it fills the model's context window. The agent keeps the summary; the whole conversation is still saved and shown.

### Review and undo changes

![The chat asks to edit the note “Plan” and shows the line it would replace](docs/images/en/approve.png)

- When OpenCode asks to edit a note, you see what it would add and remove before you approve.
- Each reply ends with the files it changed, their differences and a button to undo them, one by one or all together. You can redo them too.
- Undoing keeps anything you've edited elsewhere in the note. If the same text has changed, the plugin leaves the note as it is and tells you. A note the agent created goes to the trash.
- It doesn't need Git.

![After the reply, a list of the two changed files with their differences and buttons to undo them](docs/images/en/undo.png)

Not everything is listed: changes made by terminal commands or by subagents don't appear. If the agent replaces a whole file and its previous text couldn't be read in time, the change is shown but can't be undone. Keep backups of notes you care about.

## Requirements

- Obsidian 1.8.7 or later, on desktop.
- [OpenCode](https://opencode.ai) 2.5 or later, installed and with a model available.
- Linux, macOS or Windows.

The interface is available in English and Spanish, and follows Obsidian's language.

## Getting started

1. Enable the plugin and select the robot icon in the ribbon to open the chat.
2. If you don't have OpenCode, the chat shows how to install it. When it's ready, select **Try again**.
3. Run **OpenCode Agents: Open agents** from the command palette to create your first agent.

If the plugin can't find OpenCode, set its path in the plugin settings.

## Privacy and permissions

The plugin has no telemetry, ads or accounts of its own. To do its job, it does the following:

- **Runs a program on your computer.** It starts your installed `opencode` with the vault as its working folder. OpenCode can read and edit files and run commands, depending on its permissions and the ones you approve.
- **Network.** The plugin only connects to the OpenCode service on your own computer. So that agents can query the links between notes, it also listens on a local port (`127.0.0.1`), which other computers can't reach. It only answers OpenCode, with a password that changes each time, and it can't change anything. OpenCode sends your messages, attached notes, contexts and whatever its tools read to the model provider you select, under that provider's terms. Some providers need an account or charge for usage.
- **Files outside the vault:**

| Path | Access | Why |
|---|---|---|
| `~/.config/opencode/agents/` | Read and write | Manage global agents. Files change only when you save, rename or delete an agent |
| `~/.config/opencode/commands/` | Read | List personal commands |
| `~/.config/opencode/service.json` | Read | Get the password of the local OpenCode service. It is only sent to that service |
| `~/.config/obsidian-opencode/etiquetas.json` | Read and write | Store agent labels, shared by all your vaults |
| `~/.opencode/bin/opencode` | Run | Default location of OpenCode |

## Development

```bash
npm install
npm test        # type check, build and tests
npm run lint    # official Obsidian rules
npm run smoke   # runs your installed OpenCode on a temporary vault, without sending messages
```

To copy the build to your vaults, list their plugin folders in `.env.local` (`OBSIDIAN_PLUGIN_DIRS`, separated by commas) and run `npm run deploy`, or use `node scripts/deploy.mjs --dir=/path/to/vault/.obsidian/plugins/opencode-agents`.

Texts in the code are in English. Every text needs its Spanish translation in `src/locales/es.ts`, or the project won't compile.

To release a version, update it in `manifest.json`, `package.json` and `versions.json`, then push a tag with the same number. GitHub Actions builds the plugin and creates a draft release.

## License

[MIT](LICENSE). This is an independent project, not affiliated with OpenCode or Obsidian.
