# ![Dorshell](docs/readme-header.svg)

**A Windows SSH client with built-in SFTP.** Change directories in Bash or Zsh and the file browser follows along. Transfer files over the same connection without signing in again.

[Download (x64)](https://github.com/1bit-JS/Dorshell/releases/latest) · [Features](#features) · [한국어](README.ko.md)

Dorshell is in early development. Windows is the primary platform. macOS and Linux are untested.

## Install

Choose `Dorshell_x.y.z_x64-setup.exe` from the release assets. The installer runs under your Windows account without administrator rights.

> **Before installing**  
> The installer is currently unsigned, so Windows SmartScreen may display a warning. Check the release source and the file’s SHA-256 digest before running it. App updates are signed separately.

At startup, Dorshell checks for updates at most once a day. Open **Help** to check manually or turn off automatic checks. The app accepts updates signed with the project’s key.

## Features

- **Bring your sessions over.** Import OpenSSH hosts or saved PuTTY and KiTTY sessions.
- **Work across servers.** Split the terminal into panes, send input to multiple panes or move a tab to another monitor.
- **Stay in the same folder.** Browse, edit and transfer remote files below the terminal. In Bash and Zsh, the file list follows `cd` without extra server software.

<details>
<summary><strong>Sessions and authentication</strong></summary>

- Group and search saved sessions, mark favorites or reconnect from recent history. Quick connect remembers recent entries.
- Use a password, an OpenSSH, PEM or PuTTY `.ppk` key, or a keyboard-interactive prompt such as an OTP.
- Sign in through Bitwarden, 1Password, KeePassXC, Windows OpenSSH Agent or Pageant. Agent forwarding (`ssh -A`) is optional.
- Chain up to eight jump hosts with ProxyJump.
- Check host keys against `known_hosts`. A changed key triggers a warning. Dorshell rejects keys marked `@revoked`.
- Reuse a named account with a username and password or key across sessions.
- Import hosts from `~/.ssh/config`, including `HostName`, `Port`, `User`, `IdentityFile`, `IdentityAgent`, `ForwardAgent`, `ProxyJump`, port forwards, `Include` and wildcard defaults.
- Import PuTTY or KiTTY sessions with the host, port, user, `.ppk` key, port forwards, agent forwarding and SSH proxy as a jump host.

</details>

<details>
<summary><strong>Terminals, logs and reconnects</strong></summary>

- Drag tabs and panes to rearrange them. Send input to several panes at once.
- Move a pane or tab to a separate window and optionally keep it on top.
- Highlight log levels, timestamps, HTTP errors and IP addresses without changing the underlying output.
- Choose Default, Light, High contrast, Solarized Dark or Solarized Light. Customize the font, size and scrollback, or search the terminal. Log colors follow the theme.
- WebGL accelerates large redraws. Dorshell falls back to the standard renderer when WebGL is unavailable. You can turn it off under **View**.
- Start a session log from the context menu or always record a session. Choose text or raw output, optional timestamps and automatic cleanup. Reconnects use the same file. The default folder is `Documents\Dorshell\logs`.
- When a network or server stops responding, Dorshell retries for about five minutes. Closing the shell with `exit` ends the session.
- Copy and paste as in Windows Terminal. Dorshell asks before pasting multiple lines that the receiving program would run immediately.

</details>

<details>
<summary><strong>File transfers and editing</strong></summary>

- The SFTP browser shares the terminal’s SSH connection.
- Drag files between your computer and the server. Queue transfers, resolve conflicts, resume or retry.
- Edit remote text files in the app. The editor finishes writing a replacement before swapping it in, so an interrupted save leaves the original intact.
- Change directories with `cd` in Bash or Zsh to update the file browser.

</details>

<details>
<summary><strong>Port forwarding</strong></summary>

- Create local (`-L`), remote (`-R`) or dynamic SOCKS4/5 (`-D`) forwards on a pane’s connection.
- Save tunnels with a session to start them on connection. Add, retry or close tunnels from a pane’s context menu.

</details>

<details>
<summary><strong>Keys and saved credentials</strong></summary>

- Generate Ed25519, RSA (3072 or 4096) or ECDSA P-256 keys. Import existing keys or convert `.ppk` keys.
- Add or remove a public key in the server’s `authorized_keys`, including keys held by an SSH agent such as Bitwarden.
- Protect saved passwords and passphrases with a master password (Argon2id and AES-256-GCM). Windows DPAPI automatic unlock is optional.

</details>

<details>
<summary><strong>Command history and language</strong></summary>

- Dorshell collects frequently used commands from successful shell commands. Use `.gitignore`-style rules to exclude commands. The app skips commands that appear to contain passwords.
- Switch between English and Korean without disconnecting.

</details>

## Where data is stored

Dorshell stores its Windows data in `%APPDATA%\com.sshproject.app\`.

- `sessions.db` holds sessions, accounts and settings in SQLite. Passwords and passphrases are saved only on request, encrypted with your master password. The decryption key stays in memory while the vault is unlocked. If you forget your master password, you can reset saved secrets but cannot recover them.
- `known_hosts` holds host keys trusted in the app. Dorshell reads `~/.ssh/known_hosts` without modifying it.
- `keys\` holds generated keys and conversions from `.ppk`. Imported OpenSSH and PEM keys remain in their original locations.

Set `SSH_PROJECT_DATA_DIR` to isolate development data. To run an installed copy and a development build together, give the development build its own `WEBVIEW2_USER_DATA_FOLDER` too.

## Building from source

Dorshell uses Tauri 2 and Rust with a React and xterm.js interface.

<details>
<summary><strong>Windows prerequisites, build and release</strong></summary>

- [Rust](https://rustup.rs/) with `stable-x86_64-pc-windows-msvc`
- Visual Studio Build Tools with the “Desktop development with C++” workload
- WebView2 runtime, preinstalled on most Windows 10 and 11 systems
- Node.js 20+ and [pnpm](https://pnpm.io/)

```sh
pnpm install
pnpm tauri dev      # run in development mode
pnpm tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'   # build an installer
```

A plain `pnpm tauri build` signs update files and needs the update signing key in `TAURI_SIGNING_PRIVATE_KEY`. For a release, update `CHANGELOG.md` and the versions in `package.json` and `src-tauri/Cargo.toml`. Push a `vX.Y.Z` tag. GitHub Actions creates a draft release. Publishing it makes the update available.

</details>

## Development

- `cd src-tauri && cargo test` runs backend tests with an in-process SSH server.
- `cd src-tauri && cargo test dev_server -- --ignored --nocapture` starts a local SSH/SFTP server at `127.0.0.1:2222`. Use `tester` with password `pw` or the keys in `src-tauri/tests/fixtures`. The server maps `%TEMP%\ssh-project-dev-sftp` to `/`. Set `DEV_SFTP_ROOT` to change the folder.
- `pnpm check:i18n` checks English translations for Korean UI strings. The frontend and backend share [src/locales/en.json](src/locales/en.json).

Read the [design notes in Korean](docs/design.ko.md).

## License

Licensed under either of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
Unless you explicitly state otherwise, any contribution you submit is licensed the same way, without any additional terms.

Dorshell depends on third-party libraries under permissive licenses (MIT, Apache-2.0, BSD, ISC, Zlib and similar) and a few under MPL-2.0, used unmodified.
