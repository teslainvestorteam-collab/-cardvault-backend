FROM node:18-alpine
WORKDIR /usr/src/app

# Install deps

COPY package.json package-lock.json ./
# Install all packages so `tsx` (dev dep) is available for runtime start script
RUN npm ci
RUN npx prisma generate

# Copy source
COPY . .

EXPOSE 4000

ENV NODE_ENV=production
CMD ["npm", "run", "start"]
