#!/bin/sh
set -eu
cd "$(dirname "$0")"

case "$#" in
  2) rollback=false ;;
  1) [ "$1" = '--rollback' ] || exit 2; rollback=true ;;
  *) echo 'Usage: release.sh IMAGE COMMIT or release.sh --rollback' >&2; exit 2 ;;
esac

umask 077
mkdir -p .state
exec 9>.state/lock
flock 9

current_image= current_commit= previous_image= previous_commit=
if [ -s .state/releases ]; then
  {
    read -r current_image current_commit
    read -r previous_image previous_commit
  } < .state/releases
fi

if "$rollback"; then
  if [ -z "$previous_image" ]; then
    echo 'No previous healthy release is recorded.' >&2
    exit 1
  fi
  set -- "$previous_image" "$previous_commit"
fi
image=$1
commit=$2
case "$image" in *[!a-zA-Z0-9._:/@-]*|''|-*) exit 2 ;; esac
case "$commit" in *[!a-zA-Z0-9._-]*|'') exit 2 ;; esac

compose() {
  compose_image=$1
  shift
  ORDERTRAIL_IMAGE=$compose_image docker compose "$@"
}

activate() {
  compose "$1" up -d --wait --wait-timeout 90 --no-deps app || return 1
  compose "$1" exec -T app node -e '
    const expected = process.argv[1];
    fetch("http://127.0.0.1:3000/api/healthz", { signal: AbortSignal.timeout(5000) })
      .then(async (response) => {
        const { status, commit } = await response.json();
        if (!response.ok || status !== "ok" || commit !== expected) {
          throw new Error("Unexpected readiness response for " + expected);
        }
      }).catch((error) => { console.error(error.message); process.exitCode = 1; });
  ' "$2"
}

docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
compose "$image" up -d --wait --wait-timeout 90 db probe prometheus grafana

if ! "$rollback"; then
  # Migration scripts must be repeatable and preserve compatibility with the previous image.
  compose "$image" run --rm --no-deps migrate
fi

if ! activate "$image" "$commit"; then
  echo "Release $commit failed readiness." >&2
  if [ -n "$current_image" ]; then
    activate "$current_image" "$current_commit" || { echo 'Rollback failed.' >&2; exit 1; }
    echo "Restored $current_commit."
  else
    compose "$image" stop app
  fi
  exit 1
fi

if [ "$image" != "$current_image" ] || [ "$commit" != "$current_commit" ]; then
  printf '%s %s\n%s %s\n' "$image" "$commit" "$current_image" "$current_commit" > .state/releases.next
  mv .state/releases.next .state/releases
fi
echo "Healthy OrderTrail release: $commit"
