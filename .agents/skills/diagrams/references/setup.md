# Diagrams Setup

Read this only after a diagrams CLI command fails because of auth, browser, sandbox, or missing-command setup.

## Credentials

Mermaid rendering and local Excalidraw conversion do not require credentials.

Excalidraw Plus workspace actions require:

- `EXCALIDRAW_API_KEY`: API key for Plus workspace calls.
- `EXCALIDRAW_PLUS_BASE_URL`: optional API base URL; defaults to `https://api.excalidraw.com/api/v1`.

Do not print API keys, tokens, or credential values. If a command output includes one, summarize that setup produced the value without repeating it.

The CLI does not require credentials for `--validate` operations that use `--content` or start from an empty local scene.

## Install

Install the CLI dependencies once from the skill directory:

```bash
cd /absolute/path/to/diagrams
bun install
```

The public `scripts/diagrams.mjs` entrypoint runs the TypeScript source directly with Bun. There is no separate build step or committed `dist/` output. The browser-only renderer is compiled with `Bun.build()` when needed and cached under `node_modules/.cache/`.

## Browser

The diagrams CLI renders Mermaid and Excalidraw by running the official libraries inside a real headless browser, so layout, text metrics, and fonts are accurate. Chromium launches in single-process mode, so rendering works inside the agent sandbox without an exclusion.

It reuses a Chromium already on disk, typically one Puppeteer downloaded, and falls back to `PUPPETEER_EXECUTABLE_PATH` (the dotfiles set it to Google Chrome). Full Chrome fails to launch inside the agent sandbox with `sandbox_extension_issue_file_to_process failed`; the headless shell does not. To render inside the sandbox, install it:

```bash
npx puppeteer browsers install chrome-headless-shell
```

If Chromium still fails to launch, do not promise PNG/SVG/screenshot preview verification. Use `excalidraw plus scene validate --out ...` for schema validation and tell the user that visual verification was unavailable.

## Claude

To auto-approve CLI runs without repeated prompts, add one matching rule:

```json
{
  "permissions": {
    "allow": [
      "Skill",
      "Bash(bun run *diagrams/scripts/diagrams.mjs*)"
    ]
  }
}
```

Only the public CLI entrypoint needs permission configuration. Do not add stale entries for `mmdc` or `mermaid-to-excalidraw.ts`; the public entrypoint is `scripts/diagrams.mjs`. The rule only matches when the CLI is the sole command in the shell invocation. Read the Setup section of `SKILL.md` for the chain, pipe, and redirection restrictions.

## Codex

No rule is needed when browser rendering works inside the active sandbox. If it fails there, a rule with `decision = "allow"` runs the matching command outside the sandbox without prompting.

Add this to `~/.codex/rules/default.rules`, using the absolute path where the diagrams skill is installed:

```python
prefix_rule(
    pattern = ["bun", "run", "/absolute/path/to/diagrams/scripts/diagrams.mjs"],
    decision = "allow",
    justification = "Allow diagrams skill browser rendering and screenshots",
    match = [
        "bun run /absolute/path/to/diagrams/scripts/diagrams.mjs mermaid render /tmp/diagram.mmd --png /tmp/diagram.png",
        "bun run /absolute/path/to/diagrams/scripts/diagrams.mjs excalidraw render /tmp/scene.excalidraw --png /tmp/scene.png",
    ],
)
```

Codex matches command arguments as a prefix, so the pattern should stop at `scripts/diagrams.mjs`; subcommands and file paths can vary. API-only commands and `scene validate` never need sandbox escape.
