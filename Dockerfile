FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Vite writes this key into the browser files, so it is public and safe to pass at build time.
ARG VITE_GOOGLE_MAPS_API_KEY=
RUN npm run build && npm prune --omit=dev

FROM node:26-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/migrations ./migrations
COPY --from=build /app/dist ./dist
COPY --from=build /app/web/dist ./web/dist
USER node
EXPOSE 3000
# exec lets the server itself receive the stop signal and finish cleanly.
CMD ["sh", "-c", "node dist/scripts/migrate.js && exec node dist/server.js"]
