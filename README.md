# macOS dotfiles

This repo is a little quirky at the moment; I'm half way between a [Nix](https://nixos.org)-style setup and a stow-based one.
Eventually this will be fully Nix-based but for now we do some non-reproducible stuff with bootstrap.

## Prerequisites

1. `git`
2. `nix`
3. Nix experimental features enabled:

```bash
echo 'experimental-features = nix-command flakes' >> ~/.config/nix/nix.conf
```

## Installation Instructions

```bash
nix profile add github:collinmurch/dotfiles#pkg-set

# expect stow conflicts on first run
nix run github:collinmurch/dotfiles#bootstrap 
```

## Additional Optional Config

### Custom Environments

#### Shared environment variables (`~/.env`)

Both `env.nu` and `.zshenv` load `~/.env` on startup if it exists. Use standard `KEY=VALUE` (dotenv) format with double-quoted values. This file is gitignored so it stays local to each machine.

```
EXAMPLE_VARIABLE="some-value"
ANOTHER_VARIABLE="another-value"
```

#### Shell-specific overrides

If either of these files are present, they will be sourced by the respective shell:

- **Zsh:** `~/.zprofile`
- **Nushell:** `$nu.default-config-dir/local.nu` ([overlay](https://www.nushell.sh/book/overlays.html))

Additional sandbox permissions for Codex and Claude Code:

- **Codex:**
  - `~/.codex/rules/*.rules` (any name but `base.rules`)
  - `~/.codex/config.toml` (`config.base.toml` is merged in at initialization)
- **Claude Code:** `~/.claude/settings.json` (`~/.claude/settings.base.json` is merged in at initialization)

### Fonts

This setup includes encrypted **TX-02 (Berkely Mono)** fonts that are optionally decrypted during `bootstrap.sh` using my Bitwarden SSH key.
**JetBrains Mono** is installed and is a fallback font for all configs if **TX-02** isn't found.

### MacOS System Settings

A list of defaults & functionality explanations I prefer can be set with `/bin/zsh config_macos.sh`, which I wouldn't recommend just running. I'll probably migrate this to [nix-darwin](https://github.com/nix-darwin/nix-darwin) at some point.

### Switchblade

[Switchblade](https://github.com/anomalyco/switchblade) is configured by `.config/switchblade`, which stow links to `~/.config/switchblade`.

1. Run stow before opening Switchblade for the first time; if `~/.config/switchblade` already exists, quit the app and move that directory away first
2. Grant Accessibility access under **Privacy & Security** so window management works
3. Turn on launch at login in Switchblade's settings; macOS stores that one, not the config

- Quit Switchblade before editing or pulling `overrides.tsv`; the app only reads it at launch and rewrites it (dropping comments) when a setting changes
- `overrides.tsv` leaves out some settings that are at their default
- Scripts in `.config/switchblade/scripts` are links to `Developer/scripts`; add a link there to expose a new one
- `weather.tsv` (location) and `opencode.password` are deliberately ignored
