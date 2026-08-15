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
timeout 60 rclone --config "$RCLONE_CONFIG" delete gdrive:openclaw-backups \
    --min-age "${REMOTE_RETENTION_DAYS}d" \
    --drive-use-trash=false 2>&1 || log "Rotacion remota fallo"

# 5. Subir a Google Drive
log "Subiendo a Google Drive..."
for i in 1 2 3; do
    if timeout 120 rclone --config "$RCLONE_CONFIG" copy "$PACKAGE" gdrive:openclaw-backups/ 2>&1; then
        log "Drive: subida OK (intento $i)"
        UPLOAD_OK=1
        break
    else
        log "Drive: fallo intento $i/3, reintentando..."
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
