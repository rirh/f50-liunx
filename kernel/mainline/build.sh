#!/bin/sh
# Build the upstream ARM64 kernel and UMS9620 reference DTB for F50 bring-up.
set -eu

[ "$#" -eq 0 ] || { echo "usage: $0" >&2; exit 2; }
TOP=$(cd "$(dirname "$0")/../.." && pwd)
VERSION=7.3.6
ARCHIVE=linux-$VERSION.tar.xz
# https://cdn.kernel.org/pub/linux/kernel/v7.x/sha256sums.asc
SHA256=8183d475a76a0faffa92d6cd500af421f589dfd0300a0f1060bb875e11d45723
OUT=${F50_KERNEL_OUT:-$TOP/out}/mainline/$VERSION
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)

verify_archive() (
    cd "$1"
    if command -v sha256sum >/dev/null 2>&1; then
        printf '%s  %s\n' "$SHA256" "$ARCHIVE" | sha256sum -c -
    else
        printf '%s  %s\n' "$SHA256" "$ARCHIVE" | shasum -a 256 -c -
    fi
)

if ! verify_archive "$OUT" >/dev/null 2>&1; then
    STAGE=$(mktemp -d "$OUT/.download.XXXXXX")
    trap 'rm -rf "$STAGE"' EXIT
    curl -fLSs "https://cdn.kernel.org/pub/linux/kernel/v7.x/$ARCHIVE" -o "$STAGE/$ARCHIVE"
    verify_archive "$STAGE"
    mv -f "$STAGE/$ARCHIVE" "$OUT/$ARCHIVE"
fi

docker build --platform linux/arm64 -t f50-mainline-build "$TOP/kernel/mainline"
docker run --rm --platform linux/arm64 --user "$(id -u):$(id -g)" \
    -v "$OUT/$ARCHIVE:/input.tar.xz:ro" -v "$OUT:/out" f50-mainline-build sh -eu -c '
    mkdir /tmp/linux
    tar -xJf /input.tar.xz -C /tmp/linux --strip-components=1
    cd /tmp/linux
    make ARCH=arm64 defconfig
    scripts/config --enable ARCH_SPRD --enable SERIAL_SPRD --enable SERIAL_SPRD_CONSOLE
    make ARCH=arm64 olddefconfig
    make -j"$(nproc)" ARCH=arm64 Image sprd/ums9620-2h10.dtb
    cp arch/arm64/boot/Image arch/arm64/boot/dts/sprd/ums9620-2h10.dtb .config /out/
'
printf '%s\n' "Upstream Image and reference DTB: $OUT (F50 bring-up inputs)"
