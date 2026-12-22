#!/bin/sh
# Backs up one compose stack: the MongoDB database and the uploads volume (attachments, exports).
# Run it from the stack's folder, next to docker-compose.yml (~/opsdesk), daily from cron:
#   0 3 * * * cd ~/opsdesk && ./backup.sh >> backup.log 2>&1
# Writes BACKUP_DIR/mongo-<time>.archive.gz and uploads-<time>.tar.gz, keeps KEEP_DAYS days.
# Restore steps: docs/deployment.md, Backups.
set -eu

BACKUP_DIR=${BACKUP_DIR:-$HOME/backups/$(basename "$PWD")}
KEEP_DAYS=${KEEP_DAYS:-7}
DB=${DB:-opsdesk}
stamp=$(date -u +%Y-%m-%dT%H%MZ)
mkdir -p "$BACKUP_DIR"

# Write to .part and rename after success, so a failed run never leaves a file that looks like a backup.
save() {
  "$@" > "$out.part"
  mv "$out.part" "$out"
  echo "$(date -u +%FT%TZ) wrote $out ($(du -h "$out" | cut -f1))"
}

# ponytail: not a point-in-time snapshot; writes during the dump can land in one collection and not
# another. A whole-instance dump with --oplog (restored with --oplogReplay) is the upgrade if that matters.
out="$BACKUP_DIR/mongo-$stamp.archive.gz"
save docker compose exec -T mongo sh -c \
  'mongodump -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --quiet --db "$1" --archive --gzip' \
  sh "$DB"

out="$BACKUP_DIR/uploads-$stamp.tar.gz"
save docker compose exec -T server tar -czf - -C /app uploads

find "$BACKUP_DIR" -name '*.gz' -mtime +"$KEEP_DAYS" -delete
