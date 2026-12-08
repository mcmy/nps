#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

build_target() {
  local target="$1" os arch variant arch_tag ext="" ldflags="-s -w"
  IFS=/ read -r os arch variant <<< "$target"
  local -a go_env=(CGO_ENABLED=0 "GOOS=$os" "GOARCH=$arch")
  arch_tag="$arch"
  case "$arch/$variant" in
    arm/[567])
      go_env+=("GOARM=$variant")
      arch_tag="arm_v$variant"
      ldflags+=" -X github.com/djylb/nps/lib/install.BuildTarget=v$variant"
      ;;
    mips/softfloat|mipsle/softfloat)
      go_env+=(GOMIPS=softfloat)
      ;;
    mips64/softfloat|mips64le/softfloat)
      go_env+=(GOMIPS64=softfloat)
      ;;
    */) ;;
    *) echo "Unknown target variant: $target" >&2; return 1 ;;
  esac
  if [[ "$variant" == softfloat ]]; then
    arch_tag="${arch}_softfloat"
    ldflags+=" -X github.com/djylb/nps/lib/install.BuildTarget=softfloat"
  fi
  if [[ "$os" == windows ]]; then ext=.exe; fi

  local prefix="${os}_${arch_tag}"
  echo "Building $target"
  env "${go_env[@]}" go build -trimpath -ldflags "$ldflags" -o "npc$ext" ./cmd/npc
  tar -czf "${prefix}_client.tar.gz" "npc$ext" conf/npc.conf
  rm -f "npc$ext"
  env "${go_env[@]}" go build -trimpath -ldflags "$ldflags" -o "nps$ext" ./cmd/nps
  tar -czf "${prefix}_server.tar.gz" "nps$ext" conf/nps.conf web/views web/static
  rm -f "nps$ext"
}

build_sdk() (
  sudo apt-get update
  sudo apt-get install -y --no-install-recommends gcc-mingw-w64-i686 gcc-multilib
  stage="$(mktemp -d)"
  trap 'rm -rf -- "$stage"' EXIT
  mkdir "$stage/sdk_windows_386" "$stage/sdk_linux_386"
  CGO_ENABLED=1 GOOS=windows GOARCH=386 CC=i686-w64-mingw32-gcc \
    go build -tags sdk -trimpath -buildmode=c-shared -ldflags '-s -w -extldflags -static' \
    -o "$stage/sdk_windows_386/npc_sdk.dll" cmd/npc/sdk.go
  CGO_ENABLED=1 GOOS=linux GOARCH=386 CC=gcc \
    go build -tags sdk -trimpath -buildmode=c-shared -ldflags '-s -w -extldflags -static' \
    -o "$stage/sdk_linux_386/npc_sdk.so" cmd/npc/sdk.go
  tar -czf npc_sdk.tar.gz -C "$stage" sdk_linux_386 sdk_windows_386
)

if [[ $# -eq 0 ]]; then
  echo "Usage: $0 sdk | os/arch[/variant] ..." >&2
  exit 1
fi
if [[ $# -eq 1 && "$1" == sdk ]]; then
  build_sdk
else
  for target in "$@"; do build_target "$target"; done
fi
