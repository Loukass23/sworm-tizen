#!/usr/bin/env bash

# Exit immediately if a command exits with a non-zero status
set -e

echo "🚀 Starting SwormHarbor Setup..."

# 1. Load Environment Variables
if [ -f "./lib/env.sh" ]; then
    source ./lib/env.sh
else
    echo "❌ Error: lib/env.sh not found. Please run this script from the project root."
    exit 1
fi

# 2. Prepare Host Directories
echo "📁 Ensuring host directories for media and database exist..."
# These paths match the default docker-compose.yml volume mounts
sudo mkdir -p /srv/swormharbor/data
sudo mkdir -p /srv/swormharbor/media

# Ensure the Docker container has the correct permissions to write to the SQLite database
sudo chown -R 1000:1000 /srv/swormharbor/data
sudo chmod 775 /srv/swormharbor/media

# 3. Build and Deploy
echo "🐳 Building and deploying SwormHarbor via Docker Compose..."
docker compose up -d --build

# 4. Verification
echo "✅ SwormHarbor backend is starting in the background."
echo "🌐 The web interface and API will be available at: $SWORMHARBOR_PUBLIC_URL"
echo "🔍 To view the live logs, run: docker compose logs -f swormharbor"