# Architecture

- `apps/desktop/electron` (main process): the only code with filesystem access. The renderer gets
  opaque file IDs through the preload bridge; paths come from native dialogs, never from the peer.
- `apps/desktop/src/services` (renderer): `TransferManager` holds `TransferSession` objects. Each has
  its own signaling socket, WebRTC connection, state and progress.
- `apps/signaling-server`: NestJS with a Socket.IO gateway and in-memory sessions.
- `packages/shared`: frame format, resume bitmap, state machine and validators.

## Transfer protocol

One ordered, reliable data channel. Binary frames have a 28-byte header (magic, version, type,
transfer ID, chunk index, length). The payload is 256 KiB minus the header, because Chromium's
maximum message size is 256 KiB. Control messages are JSON.

The receiver sends `have` (bitmap of saved chunks); the sender sends the rest, with at most 128
unacknowledged chunks and a capped `bufferedAmount`. The receiver syncs data to disk, atomically
replaces the manifest, then sends `ack`. After the last chunk it hashes the file and sends `result`.

## Signaling

Requests use Socket.IO acknowledgements, so `session-created` and `session-joined` are replies rather
than separate events. Client: `create-session`, `join-session`, `rejoin-session`, `request-transfer`,
`approve-transfer`, `reject-transfer`, `sdp-offer`, `sdp-answer`, `ice-candidate`, `reconnect-peer`,
`heartbeat`, `leave-session`. Server: `receiver-connected`, `incoming-transfer-request`,
`transfer-approved`, `transfer-rejected`, `peer-ready`, the three WebRTC messages,
`peer-disconnected`, `session-expired`.

Codes are 8 random characters (40 bits), join attempts are limited to 10 per minute per address, and
each peer gets a 256-bit token for rejoining. A new receiver always needs fresh approval. Unapproved
sessions expire after 30 minutes, approved ones after 6 hours without a heartbeat.

## Decisions

- The receiver picks the folder before approval, so disk space and partial data are checked first.
- Resume is keyed on the file's SHA-256, so it survives restarts on either side.
