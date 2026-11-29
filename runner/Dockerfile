FROM node:22-alpine
WORKDIR /app/runner
COPY runner/package*.json ./
RUN npm install --omit=dev
COPY runner/src ./src
COPY shared /app/shared
# Docker socket access is host-equivalent privilege. Keep this service private
# and run it on a dedicated isolated worker host in production.
USER root
EXPOSE 8090
CMD ["npm", "start"]
