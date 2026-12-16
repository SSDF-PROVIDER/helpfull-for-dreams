# PostgreSQL with pgBackRest (issue #81): the production database, and what restores it. Keep the same PostgreSQL image as
# docker-compose.yml: a backup restores only onto the same major version and, for text ordering, the same C library.
FROM postgres:16-alpine
RUN apk add --no-cache pgbackrest
RUN mkdir -p /var/lib/pgbackrest /var/log/pgbackrest /var/spool/pgbackrest /tmp/pgbackrest \
 && chown postgres:postgres /var/lib/pgbackrest /var/log/pgbackrest /var/spool/pgbackrest /tmp/pgbackrest
# Where the backups go and the passphrase that encrypts them come from the environment (see backup.env.example).
ENV PGBACKREST_STANZA=ssdf \
    PGBACKREST_PG1_PATH=/var/lib/postgresql/data \
    PGBACKREST_PG1_USER=ssdf \
    PGBACKREST_PG1_DATABASE=ssdf \
    PGBACKREST_REPO1_CIPHER_TYPE=aes-256-cbc \
    PGBACKREST_REPO1_RETENTION_FULL=14 \
    PGBACKREST_REPO1_BUNDLE=y \
    PGBACKREST_COMPRESS_TYPE=zst \
    PGBACKREST_START_FAST=y \
    PGBACKREST_LOG_LEVEL_CONSOLE=info \
    PGBACKREST_LOG_LEVEL_FILE=off
COPY --chmod=755 backup.sh /usr/local/bin/ssdf-backup
COPY --chmod=755 record.sh /usr/local/bin/ssdf-record-backup
