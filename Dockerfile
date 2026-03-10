FROM mcr.microsoft.com/playwright:v1.58.2-jammy

# Install FFmpeg and necessary system dependencies for video processing
RUN apt-get update && apt-get install -y ffmpeg

WORKDIR /app

# Copy package files first to leverage Docker layer caching
COPY package.json package-lock.json* ./
RUN npm install

# Copy the rest of the application code
COPY . .

# Enforce headless mode for background agent operations
ENV HEADLESS=true

CMD ["npm", "run", "dev"]