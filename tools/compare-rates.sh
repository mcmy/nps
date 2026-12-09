#!/bin/sh
set -eu

baseline=${1:-c0e4c3c8}
candidate=${2:-HEAD}
rounds=${3:-5}
repo=$(git rev-parse --show-toplevel)
output=$(mktemp -d "${TMPDIR:-/tmp}/nps-rates.XXXXXX")
export GOMAXPROCS=${GOMAXPROCS:-4}
benchtime=${NPS_RATE_BENCHTIME:-4s}
bench=${NPS_RATE_BENCH:-'^BenchmarkForwardRate$'}

printf 'Results in %s\n' "$output"
{
    go version
    uname -a
    printf 'GOMAXPROCS=%s benchtime=%s bench=%s\n' "$GOMAXPROCS" "$benchtime" "$bench"
    printf '%s %s\n' "$baseline" "$(git rev-parse "$baseline")"
    printf '%s %s\n' "$candidate" "$(git rev-parse "$candidate")"
} > "$output/environment.txt"
for side in baseline candidate; do
    case "$side" in
        baseline) ref=$baseline ;;
        candidate) ref=$candidate ;;
    esac
    mkdir "$output/$side"
    git archive --output="$output/$side.tar" "$ref"
    tar -xf "$output/$side.tar" -C "$output/$side"
    cp "$repo/lib/proxy/rate_bench_test.go" "$output/$side/lib/proxy/"
    (cd "$output/$side" && go test -p 1 -c -o "$output/$side.test" ./lib/proxy)
done

round=1
while [ "$round" -le "$rounds" ]; do
    if [ "$((round % 2))" -eq 1 ]; then
        order='baseline candidate'
    else
        order='candidate baseline'
    fi
    for side in $order; do
        (cd "$output/$side" && /usr/bin/time -p "$output/$side.test" \
            -test.run '^$' -test.bench "$bench" -test.benchmem -test.benchtime "$benchtime") \
            > "$output/$side-$round.txt" 2> "$output/$side-$round.time"
    done
    round=$((round + 1))
done
if [ "${NPS_RATE_PROFILE:-0}" = 1 ]; then
    for side in baseline candidate; do
        (cd "$output/$side" && "$output/$side.test" \
            -test.run '^$' -test.bench "$bench" -test.benchtime "$benchtime" \
            -test.cpuprofile "$output/$side.cpu" -test.memprofile "$output/$side.heap") \
            > "$output/$side-profile.txt"
    done
fi
for side in baseline candidate; do
    cat "$output/$side"-[0-9]*.txt > "$output/$side.txt"
done
printf 'benchstat %s/baseline.txt %s/candidate.txt\n' "$output" "$output"
