# Signaling server only. The desktop app is a GUI and runs outside Docker.
FROM node:22-alpine AS build
WORKDIR /app
RUN npm i -g pnpm@10.28.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/signaling-server/package.json apps/signaling-server/
COPY apps/desktop/package.json apps/desktop/
RUN pnpm install --frozen-lockfile --filter "@droplink/signaling-server..."
COPY packages/shared packages/shared
COPY apps/signaling-server apps/signaling-server
RUN pnpm --filter @droplink/shared build \
  && pnpm --filter @droplink/signaling-server build \
  && pnpm --filter @droplink/signaling-server deploy --prod --legacy /out

FROM node:22-alpine
ENV NODE_ENV=production PORT=3001
WORKDIR /app
COPY --from=build /out ./
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/main.js"]