# Shanji (闪记)

A Windows desktop organizer for issues, tasks and notes, with WebDAV synchronization to the Shanji mobile app. **Version 1.0.0 · Windows x64.**

[完整中文说明](README.md)

Features include work / daily scopes, My Day, quadrants, search, capture drafts, reminder cards, photo viewing, local backups and guarded synchronization. All screenshots in the Chinese README use synthetic data.

## Install and data

From 1.2.0, the desktop app is named **Shanji (闪记)**. New artifacts use `shanji-<version>-x64-setup.exe` / `shanji-<version>-x64-portable.zip` and still run `工程记录.exe`. Existing data directories, executable filename and app identity stay unchanged. The published 1.0.0 filenames below remain valid.

Local delivery: `release/1.0.0/gongcheng-jilu-1.0.0-x64-setup.exe` or `gongcheng-jilu-1.0.0-x64-portable.zip`. Check `SHA256SUMS.txt` first. Extract the entire ZIP and run `工程记录.exe`. The installer does not launch the app automatically; uninstalling preserves user data.

Both formats default to `%APPDATA%\工程记录\`. The database is `data.db`; photos and backups are separate directories. Use the built-in manual backup, and copy the full data directory only after quitting from the tray. Credentials protected by Electron safeStorage may need to be entered again on another Windows account or computer.

Configure the same WebDAV endpoint and sync directory on desktop and mobile. Review the dry-run and cutover instructions before enabling cloud writes. Work / daily scope, plan dates and delay history currently stay on desktop.

## Development and release

Use Windows x64, Node 24.15.0 or later in Node 24, npm and Git. Dependency versions are locked. Initial setup: `npm ci`.

| Command | Purpose |
| --- | --- |
| `npm run build` | Boundaries, type checks, all tests and compilation |
| `npm run lint` | Static checks; 1.0.0 baseline: 65 warnings |
| `npm run docs:check` | Check local Markdown file links |
| `npm run pack` | Unpacked Windows application |
| `npm run release` | NSIS + ZIP + SHA-256 + release notes |

See [documentation](docs/README.md), [contributing](CONTRIBUTING.md), [security](SECURITY.md) and [changelog](CHANGELOG.md). CI configuration is present, but there is no remote repository or public download endpoint.

## License

Copyright (c) 2026 程环宇. All rights reserved. This repository follows established project conventions but is not publicly released or licensed as open source. See [LICENSE](LICENSE). Third-party materials retain their own rights.
