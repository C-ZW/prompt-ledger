[繁體中文](README.zh-TW.md)

# prompt-ledger

A Claude Code mod (a plugin with a hooks module) that records the prompts you type during a session and puts them back into the conversation after each compaction, so your original goal and constraints do not drift.

## What problem it solves

In a long Claude Code session, compaction replaces earlier messages with a summary. Over one or more compactions, the summary tends to focus on progress while softening, merging, or dropping the exact goal, scope limits, and prohibitions you stated earlier.

`prompt-ledger` keeps a separate list of the prompts you typed in the current session. After each compaction, it:

1. Inserts a user message containing your recorded prompts, each numbered in the order you typed it, right after the compaction summary.
2. Adds a `User prompt ledger` section to the system prompt telling Claude to treat those quoted prompts as the authority for the goal and scope (with the compaction summary used for progress), to ask before widening scope, not to treat side questions or short confirmations like `"ok"` as replacements for an earlier goal (while letting a newer request decide the next step once you have plainly moved on to different work, and asking when unsure), and to treat pasted logs or code as data rather than instructions.

Before a later compaction runs, the mod removes the previous ledger message from the messages sent to the compactor so the ledger itself is never summarized. After the compaction finishes, the mod rebuilds a fresh ledger from the stored entries and puts it back.

## What is recorded and what is not

Recording runs on `prompt.submit`. The timestamp is taken when the prompt is submitted, and the entry is saved after the engine accepts it. If saving fails, the prompt still goes through normally.

Recorded:

- Prompts typed by the user via the `composer`, `bridge`, or `sdk` origins.
- Non-empty text prompts (leading and trailing whitespace is trimmed; `<system-reminder>` blocks the system puts in front of a prompt are removed). If another hook rewrote the prompt before it entered (for example, redacted a secret), the rewritten text is recorded; whole blocks a hook only added before or after your prompt are left out. A slash command whose arguments a hook rewrote is not recorded. A hook that runs before this mod and rewrites the prompt is not seen: the mod records what reached it.
- Slash commands that have non-empty arguments, stored as `/<name> <args>` (with trimmed arguments), except `/prompts`.

Not recorded:

- Non-user or background prompt origins (such as `task-notification`).
- Meta prompts (`isMeta`).
- Bare slash commands with no arguments (such as `/compact`).
- Any `/prompts` command (with or without arguments).
- Empty or whitespace-only prompts.
- Prompts dropped by the engine or an earlier hook.
- Non-text content (only the prompt text or slash command with arguments is stored).

## Storage limits

Each entry stores its timestamp, its text, and (once summarized during an over-budget compaction) an optional cached summary. Three limits keep stored state within Claude Code's 100,000-character limit for a single transcript state value:

- **Single prompt length (8,000 characters):** At record time, any prompt longer than 8,000 characters is cut immediately to its first 4,000 characters and last 4,000 characters, prefixed with `[cut] ` and a count of omitted characters in the middle.
- **Entry count (500 entries):** When a 501st entry is recorded, the oldest entries are dropped, except the prompts Haiku last picked to keep word for word (see step 5 below). Before Haiku has picked any, entry #1 (your first prompt) is the one spared.
- **Total stored JSON size (90,000 characters):** Whenever the serialized entry list exceeds 90,000 characters (on record or when caching summaries), the mod repeatedly shrinks the list until it fits:
  1. If any entry has a cached summary, it discards that summary (a summary can be written again; a prompt cannot).
  2. Otherwise, it finds the entry with the longest stored text. If that text is longer than 1,200 characters, it cuts that entry to its first 500 and last 500 characters (prefixed with `[cut] `).
  3. Otherwise, it removes the oldest entry, sparing the same prompts as the entry-count limit.

## What happens at compaction

Compaction handling runs on `session.compact`.

- **Subagent compactions** (`agentId` set) are left untouched.
- **Precomputed compactions** (`trigger: 'precompute'`) have the old ledger stripped from the messages sent to the compactor, but no new ledger is inserted until the actual compaction runs.
- **Skipped compactions** are left untouched.
- **Error safety:** If building the ledger fails, the compaction result is returned unchanged.

For a normal main-session compaction:

1. **Strip the old ledger:** The mod gives each session's ledger a random 8-character `id` in its opening tag (`<user-prompt-ledger id="...">`). Before calling the compactor, any user message starting with that exact opening tag is removed (unless it is the only message, since compaction requires at least one message). A normal user prompt that happens to paste `<user-prompt-ledger>` does not match the session's `id` and is not removed.
2. **If no prompts are recorded:** No ledger message is inserted, and the `User prompt ledger` system prompt rules are turned off.
3. **Check the 2,000-token budget:** The mod estimates token counts locally as 1 token per CJK character (including Hangul and fullwidth forms) plus 1 token per 4 non-CJK characters, adding 12 tokens per row for the heading (`[n] YYYY-MM-DD HH:MM (label)`).
   - **Within 2,000 estimated tokens:** No model is called. All recorded entries go in as stored. Even if an entry had a cached summary from an earlier compaction (for example, before you removed a large entry with `/prompts drop`), its full stored text is used again.
4. **Over 2,000 estimated tokens — summarize the longest entries:**
   - Existing cached summaries are applied first.
   - If the list is still over 2,000 estimated tokens, the mod picks entries longer than 200 estimated tokens that do not yet have a cached summary, longest first, stopping as soon as shortening them to 150 estimated tokens each would bring the total within budget.
   - Each picked entry's text is sent to Claude's `haiku` model (low effort, `maxTokens: 600`, 20-second timeout) in one batch of up to 5 in parallel; one compaction summarizes at most 5 prompts, the longest first, so it makes at most 6 extra model calls (5 summaries and one digest). The summarization prompt instructs Haiku to write roughly 150 tokens in the language the user wrote in, quote the user's own instructions, limits, and prohibitions verbatim, and describe pasted logs, code, or documents in one sentence.
   - Successful summaries are saved on those entries in transcript state so later compactions reuse them without calling Haiku again. Prompts typed while summarization is running are preserved; entries dropped or cleared during summarization are excluded from the ledger.
   - **If Haiku does not answer** (error, timeout, empty reply, or unanswered): no summary is cached, so the next compaction will try again. For the current compaction, the entry is cut to its first 300 and last 300 characters (`[cut] `), or left untouched if it is 600 characters or shorter. If every one of those calls fails, the mod does not call Haiku again in that compaction (the pick-and-digest step below uses its fallback).
5. **Still over 2,000 estimated tokens — pick and digest the older prompts:**
   - If the rendered ledger still exceeds 2,000 estimated tokens and has more than 2 entries, the mod keeps as many of the newest entries as fit after reserving 350 estimated tokens for a digest and 500 for picked prompts (at least the newest entry is always kept).
   - The older entries are sent together to `haiku` (low effort, `maxTokens: 700`, 20-second timeout), with the newest ones as context, in one call. Haiku does two things: it picks up to 3 older prompts that state the work you are on now, or a limit or change of direction that still governs it (greetings, passing questions and plainly finished work are left out; an earlier goal it is unsure about is kept), and it condenses the rest into a bullet list of roughly 300 tokens in your language, preserving instructions, limits, prohibitions and scope changes.
   - The picked prompts are put back **word for word from what was stored**, not as Haiku wrote them; Haiku only says which ones. If they do not fit the 500-token room, a cached summary or a cut is used instead. The picked prompts are also the ones spared when storage limits remove old entries. In a session where your first prompt states the goal, Haiku picks it; in one that opens with a greeting, or moves on to different work, it picks the prompt that states the current work.
   - **If Haiku does not answer, or its reply has no well-formed `KEEP:` line** (or it was already skipped after a failed batch above): the prompts it picked at the previous compaction are kept word for word (entry #1 if it never picked any), and the mod builds a local fallback from the other older entries, working backward from newest to oldest, flattening whitespace and keeping the first 40 characters of each entry within a 350-estimated-token limit (of a shared row of brief prompts, as many of its newest prompts as fit, each whole), then displaying them in chronological order with a note of how many older entries were omitted.
6. **Insert the ledger and enable rules:**
   - **Brief prompts in a row share one row:** two or more consecutive brief prompts are put on one row, `[4–6] (brief, verbatim)`, with every prompt kept as typed in order and separated by ` · ` (for example `Ok · 好 · Continue`). They keep their own numbers but not their own timestamps. A prompt is brief when it is one line, does not start with `/`, has no `·` in it, is 24 characters at most, and weighs 12 at most, counting 4 for each CJK character or emoji and 1 for any other character: `ok`, `1,2,3,4`, `好`, `繼續`, `沒問題` are brief; `只修登入頁` is not. One brief prompt by itself keeps its own row. Nothing is removed: storage and the `/prompts` listing are unchanged, and the budget check (and the token total `/prompts` reports) counts a shared row as one row. A refusal such as `不要` or `stop` can sit in a shared row; the rules tell Claude that each item is a turn of its own.
   - Each row is labelled `(verbatim)`, `(brief, verbatim)`, `(summary, not verbatim)`, or `(cut, not the full text)`. The digest of older prompts is labelled `(digest of N other prompt(s), not verbatim)` or `(no digest: only the start of each other prompt, not the full text...)` (`other` is left out when no prompt was picked).
   - Any `<user-prompt-ledger` or `</user-prompt-ledger>` text inside a prompt is escaped by replacing `<` with the fullwidth character `＜` so a pasted tag cannot close the ledger block early.
   - The ledger message is placed at index 1 of the post-compaction messages—immediately after the compaction summary and never between a tool call and its result—and the `User prompt ledger` system prompt rules are enabled for subsequent turns.
   - The transcript does not show the list: a `ui.render` hook on `UserMessage` draws it as one line, `Prompt ledger added after compaction (the model reads it; /prompts lists it)`. Only the drawing changes; the model still reads the full list.

Note on "verbatim": rows labelled `(verbatim)` contain the stored prompt text, except that leading and trailing whitespace was trimmed on record, slash commands with arguments were normalized to `/<name> <args>`, and any `<user-prompt-ledger` or `</user-prompt-ledger>` tag in the text has `<` replaced with `＜`. Prompts cut at record time (> 8,000 chars), cut due to storage limits (> 90,000 JSON chars), or cut after a failed summary (> 600 chars) are labelled `(cut, not the full text)`.

## Slash command: `/prompts`

The mod registers one slash command on `session.start`. Its output is display-only (not sent to Claude as a message), and `/prompts` invocations are never added to the ledger.

- `/prompts`
  Lists all recorded prompts in the current session, numbered from `1`, with the total count, estimated token count when re-injected (counted as a compaction counts it, row headings included), the 2,000-token budget, each entry's local timestamp (`YYYY-MM-DD HH:MM`), estimated token count of the original text, a `[summarized]` marker if a cached summary exists, and a single-line preview of the first 100 characters.
- `/prompts drop <number> [number…]`
  Removes one or more entries by their numbers from `/prompts`. Numbers may be separated by spaces or commas (for example, `/prompts drop 2 5` or `/prompts drop 2,5`). Out-of-range or invalid numbers are ignored. Takes effect at the next compaction.
- `/prompts clear`
  Removes all recorded prompts in the current session. At the next compaction, no ledger is inserted and the `User prompt ledger` system prompt rules are removed.
- Any other argument (such as `/prompts help`, or `clear` followed by anything) prints the usage summary and changes nothing.

## Where data is kept and what leaves the machine

- **Local storage:** Recorded entries, the session's ledger `id`, the injection flag, the count of entries removed for space, and Haiku's last picks are stored in Claude Code's built-in plugin state with `lasts: 'transcript'`. They live only with that session's transcript (on `2.1.330`, only while the session is running: see [Requirements](#requirements)). The mod creates no files of its own and makes no direct network requests.
- **What leaves the machine:**
  - After a compaction, the injected `<user-prompt-ledger>` message and the `User prompt ledger` system prompt section are part of the conversation sent to Anthropic through Claude Code, like any other message in the session.
  - Only when a compaction exceeds 2,000 estimated tokens does the mod make extra model calls: it sends the selected long prompts (and, if still over budget, the older prompts along with the newest ones as context) to Claude's `haiku` model via `$.model.complete` using your own Claude Code account.
  - When all recorded prompts fit within 2,000 estimated tokens, no extra model calls are made.
  - The mod itself sends nothing anywhere else. Where model requests go is decided by how your Claude Code is set up.
- **Secrets:** A key or password typed or pasted into a prompt is recorded like any other text and is sent again with the list after every compaction. `/prompts drop <number>` takes it off the list, so it is not put back again; it does not remove it from the conversation itself or from a list or summary already there.

## Requirements

- Claude Code `2.1.335` or later. The mod keeps its list with the conversation (`lasts: 'transcript'`), and `2.1.330` does not support that: there the mod loads and works, but the list is kept only for the running session, so it does not come back after `--resume` or `--continue`. Versions between the two were not tested. Check your version with:

```bash
claude --version
```

- Optional: access to the `haiku` model on the account Claude Code runs under. It is used only when the list is over budget; without it the mod still works and falls back to cutting long prompts.

## Installation

### In a Claude Code terminal session

Run inside a Claude Code session:

```
/plugin install prompt-ledger --marketplace C-ZW/prompt-ledger
```

Answer `y` when prompted `Add marketplace?`, then choose a scope (`user` for every session, or `project` for the current project). When Claude Code prints `Installed prompt-ledger. Plugin is now active.`, the mod is active in that session with no restart.

### From a shell

Install at user scope (every session):

```bash
claude plugin install prompt-ledger --marketplace C-ZW/prompt-ledger
```

Install for the current project only (the plugin is enabled in the project's `.claude/settings.json`; the marketplace entry still goes into your user settings):

```bash
claude plugin install prompt-ledger --marketplace C-ZW/prompt-ledger --scope project
```

### In the Claude Code desktop app

`/plugin` does not run in the desktop app. Click `+` next to the prompt box, open **Plugins**, click **Add marketplace**, enter `C-ZW/prompt-ledger`, and then click **Add plugin**.

## Checking that it works

List installed plugins from a shell:

```bash
claude plugin list
```

Inside a Claude Code session, send any normal prompt, then run:

```
/prompts
```

You should see `1 prompt(s) recorded in this session` followed by the timestamp, estimated token count, and preview of what you typed.

To see the list put back, compact the session:

```
/compact
```

The transcript shows one line, `Prompt ledger added after compaction`, in place of the list. Then ask Claude "can you see the user prompt ledger?". It should find a message that starts with `<user-prompt-ledger` and quotes your earlier prompts, each labelled `(verbatim)`.

## Troubleshooting

- **Inspect skipped or refused hooks:** Start Claude Code with debug logging:

```bash
claude --debug
```

  The log is written to `~/.claude/debug/latest`; look for lines that mention `prompt-ledger`.

- **Verify plugin installation and version:** Run `claude plugin list` and `claude --version`.
- **`/plugin` does nothing in the desktop app:** Install through `+` next to the prompt box -> **Plugins** -> **Add marketplace** (`C-ZW/prompt-ledger`) -> **Add plugin**.
- **A prompt did not appear in `/prompts`:** Bare slash commands (like `/compact`), `/prompts` itself, meta prompts, empty inputs, and non-user origins (like task notifications) are intentionally not recorded.
- **Summaries did not run at compaction:** If Haiku fails or times out after 20 seconds, the compaction still completes using `[cut]` fallbacks (and 40-character prefixes if a digest was needed). Uncached long entries are retried on the next compaction.
- **`claude plugin validate` reports `TS2554`:** on `2.1.335` it passes; its report includes two `gating hook without .catch` notes, which are not errors. If it reports `error TS2554: Expected 3 arguments, but got 4` for each `update(..., { lasts: 'transcript' })` call (14 of them, as `2.1.330` does), your Claude Code does not keep the list with the conversation: update it (see [Requirements](#requirements)).

## Update and uninstall

Update:

```bash
claude plugin update prompt-ledger
```

Restart Claude Code for an update to apply.

Uninstall:

```bash
claude plugin uninstall prompt-ledger
```

That removes a user-scope install. If you installed with `--scope project`, run this in the project instead:

```bash
claude plugin uninstall prompt-ledger --scope project
```

Uninstalling leaves the marketplace entry in your user settings. To remove that too:

```bash
claude plugin marketplace remove prompt-ledger
```

## Known limitations

- **Not strictly verbatim under all conditions:** Prompts over 8,000 characters are cut at record time; prompts over 1,200 characters can be cut to 500 + 500 characters if total stored JSON exceeds 90,000 characters; over-budget compactions summarize or cut long prompts and digest middle prompts; whitespace is trimmed and `<user-prompt-ledger` / `</user-prompt-ledger>` tags inside prompts are escaped with fullwidth `＜`.
- **500-entry cap:** After 500 recorded prompts in one session, the oldest entries are dropped, except the prompts Haiku last picked (or entry #1 before any pick). The list then says how many prompts were removed for space, and the rules tell Claude that a removed prompt may have corrected an earlier one.
- **Single-session scope:** Entries are tied to the current transcript and do not carry over to a new session. Installed partway through a session, the mod records only the prompts typed from then on.
- **Main session only:** Subagent compactions are skipped.
- **Delayed effect of `/prompts drop` and `/prompts clear`:** Both modify the stored ledger for future compactions; they do not edit a ledger message already in the current conversation history, and clearing does not remove the `User prompt ledger` system prompt rules until the next compaction.
- **The budget is a target, not a ceiling:** The newest prompt is never left to the digest, and one compaction writes at most 5 new summaries, so the list can come out over 2,000 estimated tokens. If the newest prompt is long and was not among those five, it goes back as stored; in Chinese, Japanese or Korean it can be about 8,000 estimated tokens by itself. A later compaction may summarize it.
- **Masking done when the prompt is stored is not seen:** The mod records the text it sees at `prompt.submit`. If another mod masks it only when the row is stored (a `session.append` hook), the conversation holds the masked text, but the ledger keeps the unmasked text and can put it back into the conversation after a compaction.
- **Approximate token counting:** The estimator counts 1 token per CJK character and 1 per 4 non-CJK characters, so it can diverge from the model's exact tokenizer.
- **Haiku can pick the wrong prompts:** It sees only what you typed, not Claude's replies, so a long detour can look like a change of task. A prompt left out of one compaction is still stored and can be picked at the next.
- **Extra model calls when over budget:** Summarization and digesting use `haiku` on your own Claude Code account and add usage and latency (at most 5 summaries per compaction, up to 20 seconds, plus one pick-and-digest call of up to 20 seconds: at most 6 calls).
- **Advisory rules:** The injected system prompt rules instruct Claude how to weigh the ledger against the compaction summary, but cannot mechanically enforce compliance.
- **Tested version:** Developed and tested on Claude Code `2.1.335`. On `2.1.330` the list is not kept with the conversation (see [Requirements](#requirements)).

## Development and testing

Load the mod from a local folder for one session (reloads automatically on save):

```bash
claude --plugin-dir <folder>
```

Validate the plugin structure and hooks:

```bash
claude plugin validate <folder>
```

Note: on `2.1.335`, `claude plugin validate` passes (its report includes two `gating hook without .catch` notes). A `TS2554` for each `update(..., { lasts: 'transcript' })` call, as `2.1.330` reports, means the Claude Code running it does not support `lasts` (see [Requirements](#requirements)).

Run the test suite (48 tests in `tests/ledger.test.ts`):

```bash
claude plugin test <folder>
```

Type-check with TypeScript. After the mod is loaded for the first time, the engine writes type definitions to `.claude-plugin/types/`, which `tsconfig.json` extends. You can then run:

```bash
tsc -p <folder>
```

### File layout

```text
.claude-plugin/
  plugin.json        Plugin manifest (name, version, metadata, types entry)
  marketplace.json   Marketplace manifest pointing to ./
  icon.png           Icon for a directory listing
hooks/
  hooks.json         Registers ./register.ts as the hooks module
  register.ts        Hook handlers, storage bounds, compaction logic, /prompts command
types/
  index.d.ts         Entry type and claude-code PluginState augmentation
tests/
  ledger.test.ts     48 unit tests using claude-code/testing
tsconfig.json        Extends ./.claude-plugin/types/tsconfig.json (generated on first load)
.gitignore           Ignores .DS_Store, *.log, and .claude-plugin/types/
LICENSE              MIT License
```

## License

MIT License. See [LICENSE](LICENSE).
