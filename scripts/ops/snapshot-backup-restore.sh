#!/usr/bin/env bash
# Trusted local operator only. Never restore into an existing database.
set -euo pipefail
umask 077
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
out=''
scratch=''
cid=''
success=0
cleanup(){
 if [[ -n "$cid" ]]; then docker rm -f -v "$cid" >/dev/null 2>&1 || true; fi
 if [[ -n "$scratch" ]]; then rm -rf -- "$scratch"; fi
 if [[ "$success" -ne 1 && -n "$out" ]]; then rm -rf -- "$out"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
fail(){ printf '%s\n' "$1" >&2; exit 1; }
hash_file(){
 if command -v sha256sum >/dev/null 2>&1; then sha256sum < "$1" | awk '{print $1}';
 elif command -v shasum >/dev/null 2>&1; then shasum -a 256 < "$1" | awk '{print $1}';
 else fail 'SHA-256 utility required'; fi
}
verify_archive(){
 local actual expected
 [[ -f "$1/archive.dump" && -f "$1/archive.sha256" && ! -L "$1/archive.dump" && ! -L "$1/archive.sha256" ]] || fail 'backup files missing or symlinked'
 [[ -s "$1/archive.dump" ]] || fail 'empty backup archive'
 [[ "$(wc -c < "$1/archive.sha256" | tr -d '[:space:]')" = 65 ]] || fail 'invalid checksum file'
 expected="$(cat "$1/archive.sha256")"
 [[ "$expected" =~ ^[0-9a-f]{64}$ ]] || fail 'invalid checksum file'
 actual="$(hash_file "$1/archive.dump")"
 [[ "$actual" = "$expected" ]] || fail 'backup checksum mismatch'
}
publish_archive(){
 hash_file "$out/archive.dump" > "$out/archive.sha256"
 verify_archive "$out"
 success=1
 printf '%s\n' "$out"
}
mode="${1:-}"
case "$mode" in
 backup)
  [[ $# -eq 4 ]] || fail 'usage: backup standard|private ENV_FILE EXISTING_OUTPUT_DIRECTORY'
  case "$2" in
   standard) compose="$root/infra/compose.yaml";;
   private) compose="$root/infra/compose.private.yaml";;
   *) fail 'invalid deployment';;
  esac
  [[ -f "$3" && -d "$4" ]] || fail 'environment file or output directory missing'
  out="$(mktemp -d "$4/snapshot-backup.XXXXXXXX")"
  chmod 700 "$out"
  docker compose --env-file "$3" -f "$compose" exec -T postgres pg_dump -U smart_collection -d smart_collection --format=custom --no-owner --no-acl > "$out/archive.dump" 2>/dev/null || fail 'database backup failed'
  publish_archive
  ;;
 restore-isolated)
  [[ $# -eq 3 ]] || fail 'usage: restore-isolated TRUSTED_BACKUP_DIRECTORY EXISTING_OUTPUT_DIRECTORY'
  [[ -d "$2" && -d "$3" ]] || fail 'backup or output directory missing'
  verify_archive "$2"
  scratch="$(mktemp -d)"
  chmod 700 "$scratch"
  # Copy and independently verify the exact bytes that will be restored.
  cp -- "$2/archive.dump" "$scratch/archive.dump"
  cp -- "$2/archive.sha256" "$scratch/archive.sha256"
  verify_archive "$scratch"
  out="$(mktemp -d "$3/snapshot-quarantine.XXXXXXXX")"
  chmod 700 "$out"
  # New anonymous PGDATA volume, no host mounts, no ports, no network.
  # Trust auth is confined to this throwaway container. Never accept a target
  # container name, DB URL, or arbitrary image from caller input.
  cid="$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=smart_collection postgres:17-alpine)" || fail 'isolated restore container failed'
  [[ "$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$cid")" = none ]] || fail 'restore isolation check failed'
  ready=0
  for i in $(seq 1 60); do
   # The temporary initialization server has TCP disabled.
   if docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres -d smart_collection >/dev/null 2>&1; then ready=1; break; fi
   sleep 1
  done
  [[ "$ready" = 1 ]] || fail 'isolated database not ready'
  docker exec -i "$cid" pg_restore -U postgres -d smart_collection --no-owner --no-acl --exit-on-error --single-transaction < "$scratch/archive.dump" >/dev/null 2>&1 || fail 'isolated restore failed'
  # Only accept the current guard-aware schema. No in-place migration, promotion
  # or re-opening of content rights. All snapshots are discarded, not merely
  # expired/revoked rows, because historical rights cannot be proven complete.
  docker exec -i "$cid" psql -X -v ON_ERROR_STOP=1 -U postgres -d smart_collection >/dev/null 2>&1 <<'SQL' || fail 'restore quarantine verification failed'
BEGIN;
UPDATE source_storage_restore_guard SET quarantined_at=clock_timestamp() WHERE singleton=true AND quarantined_at IS NULL;
DELETE FROM content_snapshots;
DO $verify$
BEGIN
 -- Older guard-aware archives may predate the queue. Never migrate or
 -- recreate task authority in a recovery artifact.
 IF to_regclass('public.source_capture_jobs') IS NOT NULL THEN
  DELETE FROM public.source_capture_jobs;
  IF EXISTS(SELECT 1 FROM public.source_capture_jobs) THEN
   RAISE EXCEPTION 'restore queue not empty';
  END IF;
 END IF;
 IF (SELECT count(*) FROM source_storage_restore_guard WHERE singleton=true AND quarantined_at IS NOT NULL)<>1 OR EXISTS(SELECT 1 FROM content_snapshots)
 THEN RAISE EXCEPTION 'restore safety gate failed'; END IF;
 BEGIN
  UPDATE source_storage_restore_guard SET quarantined_at=NULL;
  RAISE EXCEPTION 'guard is reversible';
 EXCEPTION WHEN check_violation THEN NULL; END;
END $verify$;
COMMIT;
SQL
  docker exec "$cid" pg_dump -U postgres -d smart_collection --format=custom --no-owner --no-acl > "$out/archive.dump" 2>/dev/null || fail 'quarantined export failed'
  # Output is a quarantined recovery artifact, not a production-ready restore.
  printf '%s\n' 'QUARANTINED_RECOVERY_ONLY' > "$out/RESTORE_STATUS"
  publish_archive
  ;;
 verify)
  [[ $# -eq 2 ]] || fail 'usage: verify BACKUP_DIRECTORY'
  verify_archive "$2"
  printf '%s\n' 'checksum verified'
  success=1
  ;;
 *) fail 'usage: backup | restore-isolated | verify';;
esac
