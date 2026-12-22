FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY src ./src
RUN npm run build

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
# Attachments and exports (UPLOAD_DIR). Owned by node so the app can write here, and a
# fresh volume mounted on it takes this ownership (T-005).
RUN mkdir uploads && chown node:node uploads
USER node
EXPOSE 4000
CMD ["node", "dist/server.js"]