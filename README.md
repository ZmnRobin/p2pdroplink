# DropLink

Send a large file straight from one computer to another over WebRTC. The signaling server only
introduces the two computers; it never receives file data.

## Requirements

Node.js 22+ and pnpm 10 (`npm i -g pnpm@10`).

## Commands

| Task                                        | Command                        |
| ------------------------------------------- | ------------------------------ |
| Install                                     | `pnpm install`                 |
| Start the signaling server (port 3001)      | `pnpm dev:server`              |
| Start the desktop app (second terminal)     | `pnpm dev:desktop`             |
| Build everything                            | `pnpm build`                   |
| Package an installer (run on the target OS) | `pnpm package:desktop`         |
| Unit tests                                  | `pnpm test`                    |
| Two-instance end-to-end test                | `pnpm test:e2e`                |
| Type check / lint                           | `pnpm typecheck` / `pnpm lint` |

On a Linux server with no display, run the end-to-end test with `xvfb-run -a pnpm test:e2e`.

## Use

1. Sender: **Send File**, select a file, wait for the checksum, **Generate sharing code**.
2. Receiver: **Receive File**, enter the code, **Join session**, choose a folder, **Download**.
3. Sender: **Approve**.

Both computers must use the same signaling server URL (Settings).

## Resume

The receiver keeps `*.droplink-part` and `*.droplink-manifest.json` in the download folder. To resume,
join again and choose the **same folder**. If the sender closed the app, they create a new code for the
same, unchanged file and the download continues. Resume is impossible while the sender is offline.

See `docs/` for architecture, testing and deployment.

## Known limitations

- Not yet tested between two networks, on two physical computers, or on Windows or macOS.
- Largest file tested: 5 GB, on one Linux machine. The limit in code is 256 GB.
- Without a TURN server, some network pairs (common behind carrier-grade NAT) cannot connect.
- Both computers must stay awake and the sender's app open until completion.
- One transfer at a time. Sessions live in server memory, so a server restart ends them.
- The sender hashes the whole file before showing a code, and the receiver hashes it again at the end.
  Both take minutes for tens of GB, and the receiver shows no progress while verifying.
- A checksum mismatch discards the download; there are no per-chunk hashes to repair it.
- TURN credentials are static and are encrypted at rest only where the OS supports it.
- Installers are unsigned. Only the Linux AppImage has been built; it was not launched.
