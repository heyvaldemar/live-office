# Event schema v1

One Claude Code hook event becomes one UDP datagram. Nothing else leaves the machine.

```
<payload>\n<mac>
payload = {"v":1,"t":"2026-11-24T19:30:01.123Z","host":"<label>","sid":"<16 hex>","proj":"<16 hex>",
           "ev":"<event>","kind":"<kind>|null","wait":"permission|input|null"}
mac     = hex(HMAC-SHA256(secret, payload bytes))
```

| field | meaning |
|---|---|
| `v` | schema version, always 1 |
| `t` | UTC time on the sender, milliseconds |
| `host` | label from the sender's own config (`host=` in `hook.conf`); the code and the repository carry no host names |
| `sid` | first 16 hex of sha256(`CLAUDE_CODE_HOST_SESSION_ID`, else the hook's `session_id`). `CLAUDE_CODE_HOST_SESSION_ID` is the `local_…` id of a Desktop session; CLI sessions and routines have no such variable and hash the hook's own `session_id` |
| `proj` | first 16 hex of HMAC-SHA256(shared secret, `proj\0` + working folder as Claude Code writes it). A keyed hash only: folder names can be personal, and an unkeyed hash of a path can be guessed by anyone who sees the datagram. Stable per host, used only to group sessions |
| `ev` | `SessionStart`, `SessionEnd`, `PreToolUse`, `PostToolUse`, `Notification`, `Stop`, `SubagentStart`, `SubagentStop`, and two additive values: `UserPromptSubmit` (the session got a prompt and is thinking, before its first tool call) and `PreCompact` (it is compacting its context). `PostToolUseFailure` is sent as `PostToolUse`, `StopFailure` and Codex's `Interrupt` as `Stop`, `PermissionRequest` as `Notification` with `wait` `permission`. The other CLIs' own names map onto these: Gemini CLI's `BeforeTool`, `AfterTool`, `BeforeAgent`, `AfterAgent`, `PreCompress`; Crush's `TurnStart`, `TurnEnd`; Auggie's `PromptSubmit` |
| `kind` | only for `PreToolUse` and `PostToolUse`, only from the tool NAME: `edit` (Edit, Write, MultiEdit, NotebookEdit, Codex's apply_patch), `run` (Bash, PowerShell), `browser` (`mcp__Claude_Browser__*`, `mcp__claude-in-chrome__*`), `web` (WebFetch, WebSearch), `read` (Read, Grep, Glob), `agent` (Agent, Task), `ask` (AskUserQuestion), `other`; the other CLIs' tool names too, compared in lower case without `-` and `_` (Gemini's `run_shell_command`, `write_file`, `replace`, `web_fetch`; Qwen's `ask_user_question`; Crush's `bash`, `view`, `fetch`; Factory's `Execute`, `Create`, `FetchUrl`; Auggie's `str-replace-editor`, `web-search`) |
| `wait` | only for `Notification`, from `notification_type`: `permission_prompt` gives `permission`; `idle_prompt`, `elicitation_dialog`, `elicitation_url_dialog`, `agent_needs_input` give `input`; the rest `null`. The message text is never read |

Codex runs the same hook from `~/.codex/hooks.json` (`hook/merge_settings.py --codex`): its input has the same top-level fields, `Bash` is its shell, `apply_patch` its edit, and it has no `Notification`, so its wait for the user is `PermissionRequest`.

Gemini CLI, Qwen Code, Crush, Copilot CLI (registered with its PascalCase event names), Factory Droid and Auggie run it too (`hook/merge_settings.py --cli <name>`): their hook input carries the same top-level `hook_event_name`, `session_id` (Auggie: `conversation_id`), `cwd` and `tool_name`. Their notification types `ToolPermission` (Gemini) and `agent_idle` (Copilot) are a permission and an input wait. The datagram is the same eight fields for every CLI (`tools/wire_check.py` checks each).

Size: 206 to 222 bytes with a six-letter host label, whatever the input was (a 41 KB Write included); `python3 tools/wire_check.py --show` runs the real hook on every CLI's events with planted secrets and prints every datagram, and `--syscalls` (Linux, strace) shows that the datagram is the only thing the hook asks the kernel to carry out of the process.

The hook takes the identifying fields only from the top level of the JSON (depth 1, outside strings), so a nested key or text that looks like a key cannot change `ev` or `kind`.

Never sent: `tool_input`, `tool_response`, commands, paths, file names, URLs, prompts, titles, message texts, `transcript_path`, `cwd`, model names.

## Service side

- Listens on UDP and accepts a datagram only if the MAC matches the shared secret, `t` is within 120 s of the service clock, and the MAC was not seen in the last 120 s (replay).
- A malformed or unsigned datagram is dropped without an answer and counted, never logged with its content.
- The service keeps state in memory only and has a short ring buffer; nothing is written to disk.
- The page's wire panel (`I`) shows the last twelve accepted datagrams as they said themselves: `ev`, `kind`, `wait`, their size and how late they came, and which person sent them (the page already knows each `sid` as a person); never the host label or the folder hash.
