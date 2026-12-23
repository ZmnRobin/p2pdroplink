# Deployment

## Signaling server

On a VPS with Node 22: `pnpm install`, `pnpm --filter @droplink/shared build`,
`pnpm --filter @droplink/signaling-server build`, then run
`PORT=3001 node apps/signaling-server/dist/main.js` under systemd or pm2.

Put it behind HTTPS with WebSocket support, for example Caddy:

    signal.example.com {
      reverse_proxy localhost:3001
    }

Behind a proxy, all clients share one address for rate limiting. Raise the limits or read the
forwarded address (only from your own proxy) before serving many users.

## TURN (relay fallback)

Run coturn on a public server with a username and password, allow UDP 3478 and its relay port range,
and enter `turn:your-host:3478` in Settings on both computers. Relayed files use that server's
bandwidth in both directions, so check the data allowance before sending tens of GB.
