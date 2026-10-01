#!/usr/bin/env bash

# Exit immediately if a command exits with a non-zero status
set -e

echo "🛑 Initiating SwormHarbor Teardown..."

# 1. Stop and remove containers, networks, and built images
echo "🐳 Stopping containers and removing local images..."
docker compose down --rmi local -v

# 2. Data Retention Notice
echo "✅ SwormHarbor containers and network have been removed."
echo ""
echo "⚠️  IMPORTANT: Your database and media files have NOT been deleted."
echo "They are safely preserved on your host machine."
echo ""
echo "If you wish to completely wipe all SwormHarbor data and start fresh, run the following commands manually:"
echo "  sudo rm -rf /srv/swormharbor/data"
echo "  sudo rm -rf /srv/swormharbor/media"