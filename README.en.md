# Shanji (闪记)

A Windows desktop organizer for issues, tasks and notes, with WebDAV synchronization to the Shanji mobile app. **Windows x64** — see the [changelog](CHANGELOG.md) for the current version.

[完整中文说明](README.md)

Features include All Items (Today as the default page, a sortable and groupable task table with in-cell editing, all, issues and notes), notes with Markdown editing and preview, three built-in templates (meeting minutes, reflections, reading notes) that you can copy and customize, splitting meeting tasks into linked to-dos and a 30-day notes recycle bin, projects for grouping items and notes (local only, not synced to the phone), local AI tool access over MCP (off by default, this PC only, undoable writes, no deletion, memory kept as local Markdown files; AI can also read and write notes and split tasks), work / daily scopes, search across items and notes, plan and due dates, reminder cards, desktop widgets, photo viewing, backups, data packages, guarded synchronization and LAN remote access. Date calculations default to Beijing time and can follow local time in General settings. All screenshots in the Chinese README use synthetic data.

Removed since 1.6 (1.6 起已移除): capture and its global shortcut, screenshot OCR and built-in AI assistance / Q&A, My Day, the main-window quadrants / calendar / statistics, Due view, saved-filter lists and template UI, and AI settings / model services; startup clears only `ai_settings` and `ai_key_enc:<providerId>`, preserving other data, database structure, AI audit and undo.

## Install and data

From 1.2.0, the desktop app is named **Shanji (闪记)**. Artifacts use `shanji-<version>-x64-setup.exe` / `shanji-<version>-x64-portable.zip` and still run `工程记录.exe`. Existing data directories, executable filename and app identity stay unchanged.

Local delivery: `release/<version>/shanji-<version>-x64-setup.exe` or `release/<version>/shanji-<version>-x64-portable.zip`. Check `SHA256SUMS.txt` first. Extract the entire ZIP and run `工程记录.exe`. The installer does not launch the app automatically; uninstalling preserves user data.

Both formats default to `%APPDATA%\工程记录\`. The database is `data.db`; photos and backups are separate directories. Use the built-in manual backup, and copy the full data directory only after quitting from the tray. Credentials protected by Electron safeStorage may need to be entered again on another Windows account or computer.

Configure the same WebDAV endpoint and sync directory on desktop and mobile. Review the dry-run and cutover instructions before enabling cloud writes. Since 1.4.0, plan dates and work / daily scope sync with mobile via protocol v2, falling back to 1.1 on older phones; delay history currently stays on desktop.

## Development and release

Use Windows x64, Node 24.15.0 or later in Node 24, npm and Git. Dependency versions are locked. Initial setup: `npm ci`.

| Command | Purpose |
| --- | --- |
| `npm run build` | Boundaries, type checks, all tests and compilation |
| `npm run lint` | Static checks; warning cap 68 enforced by --max-warnings in package.json |
| `npm run docs:check` | Check local Markdown file links |
| `npm run pack` | Unpacked Windows application |
| `npm run release` | NSIS + ZIP + SHA-256 + release notes |

See [documentation](docs/README.md), [contributing](CONTRIBUTING.md), [security](SECURITY.md) and [changelog](CHANGELOG.md). CI configuration is present; the repository has a private remote and is not publicly released — whether hosted CI actually runs is unverified. There is no public download endpoint.

## License

Copyright (c) 2026 程环宇. All rights reserved. This repository follows established project conventions but is not publicly released or licensed as open source. See [LICENSE](LICENSE). Third-party materials retain their own rights.
