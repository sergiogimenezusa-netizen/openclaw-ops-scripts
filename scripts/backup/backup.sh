#!/bin/bash
#
# backup.sh — Backup unificado: local + off-site a Google Drive
# Cifrado: GPG (RSA 4096)
# Retencion local: 7 dias
# Retencion remota: 14 dias
#

set -euo pipefail

TIMESTAMP=$(date +%Y%m%d_%H%M%S)
BACKUP_DIR="/var/backups"
TMP_DIR=$(mktemp -d)
LOG_FILE="/var/log/backup.log"
GPG_KEY="23CB944CD3C1635D2991BB94F555AEB00FB9E53B"
RCLONE_CONFIG="/root/.config/rclone/rclone.conf"
LOCAL_RETENTION_DAYS=7
REMOTE_RETENTION_DAYS=14
UPLOAD_OK=0

log() { echo "[$(date '+%F %T')] $*" | tee -a "$LOG_FILE"; }

append_command_output() {
    local prefix="$1"
    local output_file="$2"

    if [[ -s "$output_file" ]]; then
        sed "s/^/${prefix}/" "$output_file" | tee -a "$LOG_FILE" >&2
    fi
}

classify_rclone_error() {
    local output_file="$1"

    if grep -qi "storageQuotaExceeded" "$output_file"; then
        echo "storage quota exceeded"
    elif grep -qi "rateLimitExceeded\\|RATE_LIMIT_EXCEEDED\\|Quota exceeded for quota metric 'Queries'" "$output_file"; then
        echo "drive api rate limit exceeded"
    elif grep -qi "timed out\\|context deadline exceeded" "$output_file"; then
        echo "timeout"
    elif grep -qi "connection.*reset\\|TLS handshake timeout\\|server closed idle connection" "$output_file"; then
        echo "network transport error"
    else
        echo "unknown remote error"
    fi
}

cleanup() {
    rm -rf "$TMP_DIR"
    log "Limpieza temporal OK."
}
trap cleanup EXIT

START_TIME=$(date +%s)

# 1. MySQL dump
log "Iniciando dump MySQL trainer..."
DUMP_FILE="$TMP_DIR/mysql-trainer-${TIMESTAMP}.sql.gz"
timeout 60 docker exec trainer_mysql mysqldump \
    -uroot -proot_password \
    --single-transaction --routines --triggers \
    --databases trainer_app 2>/dev/null | gzip > "$DUMP_FILE" || log "MySQL dump fallo"
log "MySQL: $(du -h "$DUMP_FILE" 2>/dev/null | cut -f1 || echo '0')"

# 2. Backup de datos criticos
log "Empaquetando datos criticos..."

FILES_TAR="$TMP_DIR/files-${TIMESTAMP}.tar.gz"
timeout 120 tar czf "$FILES_TAR" \
    --exclude='media/inbound' \
    --exclude='node_modules' \
    --exclude='*.json.bak*' \
    --exclude='*.json.backup*' \
    --exclude='.git' \
    -C /root/.openclaw/workspace \
    . 2>/dev/null || log "Empaquetado workspace fallo parcialmente"
log "Workspace: $(du -h "$FILES_TAR" 2>/dev/null | cut -f1 || echo '0')"

CONFIG_TAR="$TMP_DIR/config-${TIMESTAMP}.tar.gz"
timeout 30 tar czf "$CONFIG_TAR" \
    -C /root/.openclaw openclaw.json agents \
    -C /etc/nginx sites-enabled \
    2>/dev/null || true
log "Configs: $(du -h "$CONFIG_TAR" 2>/dev/null | cut -f1 || echo '0')"

# 3. Cifrar con GPG
log "Cifrando backups..."
ENCRYPTED_DIR="$BACKUP_DIR/encrypted"
mkdir -p "$ENCRYPTED_DIR"

PACKAGE="$ENCRYPTED_DIR/backup-${TIMESTAMP}.tar.gz.gpg"
tar czf - -C "$TMP_DIR" \
    "mysql-trainer-${TIMESTAMP}.sql.gz" \
    "files-${TIMESTAMP}.tar.gz" \
    "config-${TIMESTAMP}.tar.gz" \
    | timeout 120 gpg --batch --trust-model always -e -r "$GPG_KEY" \
    > "$PACKAGE" 2>/dev/null || log "Cifrado fallo"

log "Paquete cifrado: $(du -h "$PACKAGE" 2>/dev/null | cut -f1 || echo '0') -> $PACKAGE"

# 4. Limpiar Drive antes de subir para liberar cuota real
log "Rotando backups remotos (>${REMOTE_RETENTION_DAYS}d en Drive, borrado permanente)..."
RCLONE_DELETE_LOG="$TMP_DIR/rclone-delete-${TIMESTAMP}.log"
if ! timeout 60 rclone --config "$RCLONE_CONFIG" delete gdrive:openclaw-backups \
    --min-age "${REMOTE_RETENTION_DAYS}d" \
    --drive-use-trash=false >"$RCLONE_DELETE_LOG" 2>&1; then
    append_command_output "[rclone delete] " "$RCLONE_DELETE_LOG"
    log "Rotacion remota fallo: $(classify_rclone_error "$RCLONE_DELETE_LOG")"
fi

# 5. Subir a Google Drive
log "Subiendo a Google Drive..."
for i in 1 2 3; do
    RCLONE_COPY_LOG="$TMP_DIR/rclone-copy-${TIMESTAMP}-attempt-${i}.log"
    if timeout 120 rclone --config "$RCLONE_CONFIG" copy "$PACKAGE" gdrive:openclaw-backups/ \
        >"$RCLONE_COPY_LOG" 2>&1; then
        log "Drive: subida OK (intento $i)"
        UPLOAD_OK=1
        break
    else
        append_command_output "[rclone copy] " "$RCLONE_COPY_LOG"
        log "Drive: fallo intento $i/3 ($(classify_rclone_error "$RCLONE_COPY_LOG")), reintentando..."
        sleep 15
    fi
done

# 6. Rotacion local
log "Rotando backups locales (>${LOCAL_RETENTION_DAYS}d)..."
find "$ENCRYPTED_DIR" -name "*.gpg" -mtime +$LOCAL_RETENTION_DAYS -delete 2>/dev/null || true

if [[ "$UPLOAD_OK" -ne 1 ]]; then
    log "Backup incompleto: no se pudo subir el paquete a Google Drive."
    exit 1
fi

ELAPSED=$(($(date +%s) - START_TIME))
log "Backup completado en ${ELAPSED}s."
