#syntax=docker/dockerfile:1.7-labs
FROM node:lts-alpine AS base

FROM base AS builder
WORKDIR /app
COPY package-lock.json* .
COPY --parents **/package.json .

# Cache npm's download cache to speed up workspace installation.
RUN --mount=type=cache,target=/root/.npm npm install

COPY . .

# The route manifest is evaluated while Nx creates the project graph. Bootstrap
# the two runtime packages it imports so a clean checkout can create that graph;
# the regular Nx build below then rebuilds every dependency through its target.
RUN ./node_modules/.bin/esbuild "packages/core/src/**/*.ts" \
    --outbase=packages/core/src \
    --outdir=packages/core/dist \
    --format=esm \
    --platform=node \
    --packages=external
RUN ./node_modules/.bin/esbuild "packages/spec/src/**/*.ts" \
    --outbase=packages/spec/src \
    --outdir=packages/spec/dist \
    --format=esm \
    --platform=node \
    --packages=external

FROM builder as frontend
ARG SPEC
ARG BASE
WORKDIR /app
ENV NX_DAEMON=false
ENV NODE_ENV=production
ENV VITE_SPEC=${SPEC}
ENV VITE_BASE=${BASE}
ENV VITE_SDK_IT_STATIC=true
RUN --mount=type=cache,id=nx,target=/app/.nx ./node_modules/.bin/nx run apiref:build:production

FROM scratch AS artifact
COPY --from=frontend /app/packages/apiref/dist/client/ /
