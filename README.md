<p align="center">
  <img src="docs/Dorshell-banner.png" alt="Dorshell — SSH workspace" width="100%">
</p>

<p align="center">
  <b>English</b> · <a href="README.ko.md">한국어</a>
</p>

# Dorshell

A desktop SSH client that keeps your sessions, keys and file transfers in one place.
Built with Tauri 2 and Rust, with a React + xterm.js interface.

> **Status:** early development (v0.6). Windows is the primary target; macOS and Linux are not tested yet.

## Installing

Download `Dorshell_x.y.z_x64-setup.exe` from [Releases](https://github.com/1bit-JS/Dorshell/releases/latest) and run it. It installs for your Windows account only, so no administrator rights are needed. Dorshell then checks for new versions once a day when it starts (you can turn this off, or check by hand, in Help).

The installer is not code-signed yet, so Windows SmartScreen may say "Windows protected your PC" the first time. Choose **More info**, then **Run anyway**. Updates are signed separately, and the app installs only updates signed with the project's key.

## Features

**Sessions and connections**
- Saved sessions with groups and search, favorites and recent connections, plus quick connect (with recent history)
- Password and public key authentication (OpenSSH, PEM and PuTTY `.ppk` keys), plus keyboard-interactive prompts such as verification codes (OTP)
- SSH agent login with keys kept in Bitwarden, 1Password, KeePassXC, Windows OpenSSH Agent or Pageant, and optional agent forwarding (`ssh -A`)
- Jump hosts (ProxyJump), chained up to 8 hops: a jump host can have its own jump host
- Host key verification against `known_hosts`, with a warning when a key changes; keys marked `@revoked` are refused
- Named accounts (user name + password or key) that several sessions can share
- Import hosts from `~/.ssh/config` (`HostName`, `Port`, `User`, `IdentityFile`, `IdentityAgent`, `ForwardAgent`, `ProxyJump`, port forwards, `Include` and wildcard defaults)
- Import saved PuTTY and KiTTY sessions (host, port, user, `.ppk` key, port forwards, agent forwarding, SSH proxy as a jump host)

**Terminal**
- Tabs and split panes; drag panes and tabs to rearrange them
- Synchronized input across panes
- Pop a pane, or a whole tab, out into its own window (for example on another monitor), with an always-on-top option
- Log highlighting (levels, timestamps, HTTP errors, IP addresses) that only colors the screen, never the output
- Five color themes (Default, Light, High contrast, Solarized Dark and Light), font choice, search, adjustable font size and scrollback; log highlighting follows the theme
- WebGL (GPU) rendering uses less CPU and keeps large panes and full-screen redraws smooth; it falls back to the standard renderer when unavailable and can be turned off in the View menu
- Session logs save a pane's shell output to a file (start from the right-click menu, or always record a session): text-only or raw format, optional time on each line, one file across reconnects, and optional cleanup of old logs. The default folder is `Documents\Dorshell\logs` and can be changed
- Automatic reconnect when the network drops or the server stops responding (not when you end the shell with `exit`), retrying for about 5 minutes
- Copy and paste like Windows Terminal; multi-line pastes are confirmed first when the receiving program would run them right away

**Files**
- SFTP browser docked under the terminal, sharing the terminal's connection (no second login)
- Drag and drop between your PC and the server, with a transfer queue, conflict handling, resume and retry
- Built-in editor for remote text files; saves replace the file atomically, so a dropped connection never truncates it
- The file browser follows `cd` in the terminal (bash and zsh, without installing anything on the server)

**Tunnels**
- Local (-L), remote (-R) and dynamic SOCKS4/5 (-D) port forwarding over the pane's connection
- Save tunnels in a session to open them on every connect; add, retry or close tunnels in an open pane from its context menu

**Keys and secrets**
- Generate Ed25519, RSA (3072/4096) and ECDSA P-256 keys; import existing keys; convert `.ppk`
- Install or remove a public key in the server's `authorized_keys` (including keys held by an SSH agent such as Bitwarden)
- Saved passwords and passphrases are encrypted with a master password (Argon2id → AES-256-GCM); optional auto-unlock with Windows DPAPI

**Other**
- Frequently used commands are collected from successful shell commands, with `.gitignore`-style exclusion rules; commands that look like they contain a password are never stored
- English and Korean interface, switchable at any time without dropping connections

### Planned
Installers with automatic updates.

## Building from source

Requirements (Windows):
- [Rust](https://rustup.rs/) (`stable-x86_64-pc-windows-msvc`)
- Visual Studio Build Tools with the "Desktop development with C++" workload
- WebView2 runtime (preinstalled on most Windows 10/11 systems)
- Node.js 20+ and [pnpm](https://pnpm.io/)

```sh
pnpm install
pnpm tauri dev      # run in development mode
pnpm tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'   # build an installer
```

A plain `pnpm tauri build` also signs the update files, so it needs the update signing key in `TAURI_SIGNING_PRIVATE_KEY`. Releases are built by GitHub Actions instead: update `CHANGELOG.md` and the version in `package.json` and `src-tauri/Cargo.toml`, then push a `vX.Y.Z` tag. The workflow uploads a draft release, which goes out to users once it is published.

## Development

- `cd src-tauri && cargo test` runs the backend tests. They start an SSH server inside the test process, so no external server is needed.
- `cd src-tauri && cargo test dev_server -- --ignored --nocapture` starts a local SSH/SFTP server for trying the app by hand: `127.0.0.1:2222`, user `tester`, password `pw` (or the keys in `src-tauri/tests/fixtures`). It serves a `ssh-project-dev-sftp` folder under `%TEMP%` as `/`; set `DEV_SFTP_ROOT` to use another folder.
- `pnpm check:i18n` checks that every UI string has an English translation. Korean strings are the keys, and the translations live in [`src/locales/en.json`](src/locales/en.json) (shared by the frontend and the backend).

Design notes, written in Korean, are in [docs/design.ko.md](docs/design.ko.md).

## Where data is stored

On Windows, everything is in `%APPDATA%\com.sshproject.app\`:

- `sessions.db`: sessions, accounts and settings (SQLite). Passwords and passphrases are stored only if you choose to save them, encrypted with your master password. The decryption key is kept only in memory while the vault is unlocked. If you forget the master password, you can reset the saved secrets, but they cannot be recovered.
- `known_hosts`: host keys you trusted in the app. Your `~/.ssh/known_hosts` is read but never modified.
- `keys\`: keys generated in the app and keys converted from `.ppk`. Imported OpenSSH and PEM keys stay where they are.

To keep development data separate, set `SSH_PROJECT_DATA_DIR` to another folder. When running an installed copy and a development build at the same time, also set `WEBVIEW2_USER_DATA_FOLDER` to a different folder.

## License

Licensed under either of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
Unless you explicitly state otherwise, any contribution you submit is licensed the same way, without any additional terms.

Dorshell depends on third-party libraries under permissive licenses (MIT, Apache-2.0, BSD, ISC, Zlib and similar) and a few under MPL-2.0, used unmodified.
