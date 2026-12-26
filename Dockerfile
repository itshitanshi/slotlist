FROM node:22-slim
WORKDIR /app
COPY package.json *.js ./
COPY public ./public
ENV DB_PATH=/data/signups.db
RUN mkdir /data && chown node /data
USER node
EXPOSE 3000
CMD ["node", "server.js"]
