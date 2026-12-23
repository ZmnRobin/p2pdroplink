# Testing

`pnpm test` runs unit tests. `pnpm test:e2e` starts a server and two app instances, pauses, kills the
receiver mid-transfer, resumes and compares SHA-256. `FILE_MB=5120` changes the size (default 300;
very small files finish too quickly for the pause and kill steps). It needs twice that in free disk.

## Two computers on different networks

1. Deploy the signaling server (see deployment.md) and set its `https://` URL in both apps.
2. Put each computer on a different internet connection, for example home broadband and a phone hotspot.
3. Send a 10 MB file. Note whether the app says Direct or Relay.
4. Repeat with 1 GB, 5 GB and 30 GB. During one run, turn Wi-Fi off for 30 seconds and back on.
5. If it cannot connect, configure TURN on both computers and retry.
