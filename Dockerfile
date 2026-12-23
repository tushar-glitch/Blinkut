# syntax=docker/dockerfile:1
# One image recipe for every service: docker build --build-arg APP=inventory .

FROM node:26.15.1-alpine3.25 AS build
RUN npm install --global pnpm@12.30.1
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages packages
COPY apps apps
RUN pnpm install --frozen-lockfile
RUN pnpm --recursive build
ARG APP
RUN pnpm --filter "@blinkut/${APP}" deploy --prod --legacy /out

FROM node:26.15.1-alpine3.25
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out .
USER node
CMD ["node", "dist/main.js"]
