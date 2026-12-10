FROM node:24.16.0-alpine
WORKDIR /app
COPY deploy/issuer/*.mjs ./
USER 1000:1000
EXPOSE 8080
ENTRYPOINT ["node","server.mjs"]
