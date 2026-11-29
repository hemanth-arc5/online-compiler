FROM node:22-alpine
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm install --omit=dev && addgroup -S app && adduser -S app -G app
COPY backend/src ./src
COPY shared /app/shared
USER app
EXPOSE 8080
CMD ["npm", "start"]
