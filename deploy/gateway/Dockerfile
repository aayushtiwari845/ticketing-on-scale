FROM node:24.16.0-alpine AS build
WORKDIR /src/web
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build
FROM nginxinc/nginx-unprivileged:1.30.0-alpine
COPY --from=build /src/web/dist /usr/share/nginx/html
COPY deploy/gateway/nginx.conf deploy/gateway/catalog-cache.conf deploy/gateway/start.sh /app/
USER 101:101
EXPOSE 8080
ENTRYPOINT ["sh","/app/start.sh"]
