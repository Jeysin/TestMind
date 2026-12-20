FROM node:24-alpine AS build
WORKDIR /app
RUN npm install -g pnpm@12.16.1
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @testmind/web build

FROM nginx:alpine AS runtime
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
COPY --from=build /app/deploy/docker/web.nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
