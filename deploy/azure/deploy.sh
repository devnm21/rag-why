#!/usr/bin/env bash
# Live Azure deployment helper (not run by CI). Bash 3.2 compatible.
set -euo pipefail
set +x

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

usage() {
  cat <<'EOF'
Usage: deploy/azure/deploy.sh check
       deploy/azure/deploy.sh deploy --parameters <parameters.json> [--resource-group <name>]

  check   Run local static checks (same as check.sh).
  deploy  Two-phase Container Apps deployment (never run with example placeholders).
EOF
}

cmd_check() {
  bash "$SCRIPT_DIR/check.sh"
}

show_storage_error() {
  if grep -E -q 'AccountKey=|DefaultEndpointsProtocol|SharedAccessSignature|sig=' "$storage_err"; then
    echo "error: storage command failed; output omitted because it may include a credential" >&2
  else
    echo "error: storage command failed" >&2
    cat "$storage_err" >&2
  fi
}

storage_exists() {
  local kind="$1"
  local name="$2"
  if ! az storage "$kind" exists --name "$name" --auth-mode key --query exists -o tsv >"$exists_out" 2>"$storage_err"; then
    show_storage_error
    exit 1
  fi
  tr -d '[:space:]' <"$exists_out"
}

ensure_storage_container() {
  local exists
  exists="$(storage_exists container documents)"
  if [ "$exists" = "true" ]; then
    return 0
  fi
  if ! az storage container create --name documents --public-access off --auth-mode key -o none 2>"$storage_err"; then
    show_storage_error
    exit 1
  fi
}

ensure_storage_queue() {
  local exists
  exists="$(storage_exists queue "$1")"
  if [ "$exists" = "true" ]; then
    return 0
  fi
  if ! az storage queue create --name "$1" --auth-mode key -o none 2>"$storage_err"; then
    show_storage_error
    exit 1
  fi
}

refuse_unsafe_parameters() {
  local file="$1"
  local base
  base="$(basename "$file")"
  if [ "$base" = "parameters.example.json" ]; then
    echo "error: refuse to deploy with parameters.example.json" >&2
    exit 1
  fi
  if grep -q 'EXAMPLE_NOT_A_SECRET' "$file"; then
    echo "error: parameters file still contains EXAMPLE_NOT_A_SECRET placeholders" >&2
    exit 1
  fi
  if grep -q '00000000-0000-0000-0000-000000000000' "$file"; then
    echo "error: parameters file still contains example subscription id" >&2
    exit 1
  fi
}

cmd_deploy() (
  local params_file=""
  local resource_group=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --parameters)
        params_file="${2:-}"
        shift 2
        ;;
      --resource-group)
        resource_group="${2:-}"
        shift 2
        ;;
      *)
        echo "error: unknown argument $1" >&2
        usage >&2
        exit 1
        ;;
    esac
  done
  if [ -z "$params_file" ]; then
    echo "error: --parameters is required" >&2
    usage >&2
    exit 1
  fi
  if [ ! -f "$params_file" ]; then
    echo "error: parameters file not found" >&2
    exit 1
  fi
  refuse_unsafe_parameters "$params_file"

  if [ -z "$resource_group" ]; then
  resource_group="$(node -e "
    const fs = require('fs');
    const j = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
    const v = j.resourceGroup || j.metadata?.resourceGroup;
    if (!v) process.exit(2);
    console.log(v);
  " "$params_file" 2>/dev/null)" || {
      echo "error: pass --resource-group or set top-level resourceGroup in parameters JSON metadata" >&2
      exit 1
    }
  fi

  local deploy_temp secrets_file arm_params storage_err exists_out
  umask 077
  deploy_temp="$(mktemp -d "${TMPDIR:-/tmp}/ragwhy-deploy.XXXXXX")"
  secrets_file="$deploy_temp/secrets.json"
  arm_params="$deploy_temp/arm-parameters.json"
  storage_err="$deploy_temp/storage-errors"
  exists_out="$deploy_temp/storage-exists"
  trap 'rm -f -- "$arm_params" "$secrets_file" "$storage_err" "$exists_out"; rmdir -- "$deploy_temp"' EXIT
  node "$SCRIPT_DIR/deploy-prepare.mjs" "$params_file" "$secrets_file"
  RAGWHY_BASE_PARAMS="$params_file" node "$SCRIPT_DIR/deploy-arm-params.mjs" "$secrets_file" "$arm_params"

  local deploy_name="rag-why-phase1-$(date +%s)"
  echo "Deploying phase 1 (includeApps=false)..."
  az deployment group create \
    --name "$deploy_name" \
    --resource-group "$resource_group" \
    --template-file "$SCRIPT_DIR/main.bicep" \
    --parameters "@${arm_params}" \
    --parameters includeApps=false \
    --mode Incremental \
    --output none \
    --only-show-errors

  local job_name env_id default_domain web_app_name public_origin
  job_name="$(az deployment group show -g "$resource_group" -n "$deploy_name" --query properties.outputs.migrateJobName.value -o tsv)"
  env_id="$(az deployment group show -g "$resource_group" -n "$deploy_name" --query properties.outputs.managedEnvironmentId.value -o tsv)"
  default_domain="$(az deployment group show -g "$resource_group" -n "$deploy_name" --query properties.outputs.defaultDomain.value -o tsv)"

  if [ -z "$default_domain" ]; then
    default_domain="$(az containerapp env show --ids "$env_id" --query properties.defaultDomain -o tsv)"
  fi
  if [ -z "$default_domain" ]; then
    echo "error: environment defaultDomain is empty" >&2
    exit 1
  fi

  web_app_name="$(node -e "
    const fs=require('fs');
    const p=JSON.parse(fs.readFileSync(process.argv[1],'utf8')).parameters;
    console.log(p.webAppName.value);
  " "$params_file")"
  if [ -z "$web_app_name" ]; then
    echo "error: webAppName is empty" >&2
    exit 1
  fi
  public_origin="https://${web_app_name}.${default_domain}"

  local storage_cs
  storage_cs="$(node -e "process.stdout.write(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).storageConnectionString)" "$secrets_file")"
  export AZURE_STORAGE_CONNECTION_STRING="$storage_cs"
  unset storage_cs

  echo "Ensuring storage container and queues exist (create-only)..."
  ensure_storage_container
  ensure_storage_queue document-ingest
  ensure_storage_queue document-ingest-poison
  ensure_storage_queue blob-delete
  unset AZURE_STORAGE_CONNECTION_STRING

  echo "Starting migration job..."
  local exec_name status attempts
  exec_name="$(az containerapp job start --name "$job_name" --resource-group "$resource_group" --query name -o tsv)"
  if [ -z "$exec_name" ]; then
    echo "error: migration job did not return an execution name" >&2
    exit 1
  fi
  status=""
  attempts=0
  while [ "$attempts" -lt 210 ]; do
    status="$(az containerapp job execution show --name "$job_name" --resource-group "$resource_group" --job-execution-name "$exec_name" --query properties.status -o tsv)"
    echo "${exec_name} ${status}"
    case "$status" in
      Succeeded) break ;;
      Failed|Cancelled|Degraded|Error)
        echo "error: migration job did not succeed" >&2
        exit 1
        ;;
    esac
    attempts=$((attempts + 1))
    sleep 10
  done
  if [ "$status" != "Succeeded" ]; then
    echo "error: migration job timed out before success" >&2
    exit 1
  fi

  local deploy_name2="rag-why-phase2-$(date +%s)"
  echo "Deploying phase 2 (includeApps=true) publicWebOrigin=${public_origin}"
  az deployment group create \
    --name "$deploy_name2" \
    --resource-group "$resource_group" \
    --template-file "$SCRIPT_DIR/main.bicep" \
    --parameters "@${arm_params}" \
    --parameters includeApps=true publicWebOrigin="$public_origin" \
    --mode Incremental \
    --output none \
    --only-show-errors

  echo "Deploy finished."
)

main() {
  local cmd="${1:-}"
  shift || true
  case "$cmd" in
    check) cmd_check "$@" ;;
    deploy) cmd_deploy "$@" ;;
    ""|-h|--help) usage ;;
    *)
      echo "error: unknown command $cmd" >&2
      usage >&2
      exit 1
      ;;
  esac
}

main "$@"