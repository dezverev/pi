#!/bin/sh
# Install or update zzpi from a dezverev/pi GitHub Release.
set -eu

repo=${ZZPI_RELEASE_REPO:-dezverev/pi}
version=${ZZPI_RELEASE_VERSION:-}
release_base=${ZZPI_RELEASE_BASE:-https://github.com/$repo/releases}
root=${ZZPI_INSTALL_ROOT:-$HOME/.local/share/zzpi}
bin_dir=${ZZPI_INSTALL_BIN_DIR:-$HOME/.local/bin}

command -v curl >/dev/null 2>&1 || { echo 'curl is required to install zzpi' >&2; exit 1; }
command -v tar >/dev/null 2>&1 || { echo 'tar is required to install zzpi' >&2; exit 1; }

if [ -z "$version" ]; then
	location=$(curl -fsSIL -o /dev/null -w '%{url_effective}' "$release_base/latest")
	version=${location##*/}
	version=${version#v}
fi
case "$version" in ''|*[!0-9A-Za-z._+-]*) echo "Invalid zzpi version: $version" >&2; exit 1;; esac

case "$(uname -s)-$(uname -m)" in
	Darwin-arm64) asset=pi-darwin-arm64.tar.gz ;;
	Darwin-x86_64) asset=pi-darwin-x64.tar.gz ;;
	Linux-aarch64|Linux-arm64) asset=pi-linux-arm64.tar.gz ;;
	Linux-x86_64|Linux-amd64) asset=pi-linux-x64.tar.gz ;;
	*) echo "Unsupported platform: $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac

download=$release_base/download/v$version
tmp=$(mktemp -d "${TMPDIR:-/tmp}/zzpi-install.XXXXXX")
trap 'rm -rf "$tmp"' EXIT INT TERM
curl -fsSL "$download/SHA256SUMS" -o "$tmp/SHA256SUMS"
expected=$(awk -v file="$asset" '$2 == file { sub(/^\\/, "", $1); print $1; exit }' "$tmp/SHA256SUMS")
[ ${#expected} -eq 64 ] || { echo "Release v$version is missing a valid checksum for $asset" >&2; exit 1; }
curl -fsSL "$download/$asset" -o "$tmp/$asset"
if command -v sha256sum >/dev/null 2>&1; then
	actual=$(sha256sum "$tmp/$asset" | awk '{print $1}')
else
	actual=$(shasum -a 256 "$tmp/$asset" | awk '{print $1}')
fi
[ "$actual" = "$expected" ] || { echo "Checksum mismatch for $asset" >&2; exit 1; }

mkdir -p "$root/versions" "$bin_dir" "$tmp/extract"
tar -xzf "$tmp/$asset" -C "$tmp/extract"
source=$tmp/extract/pi
[ -x "$source/zzpi" ] || { echo "Archive does not contain zzpi" >&2; exit 1; }
rm -rf "$root/versions/.new-$version"
mv "$source" "$root/versions/.new-$version"
rm -rf "$root/versions/$version"
mv "$root/versions/.new-$version" "$root/versions/$version"
printf '%s\n' "$version" > "$root/current-version.new"
mv -f "$root/current-version.new" "$root/current-version"

quoted_root=$(printf '%s' "$root" | sed "s/'/'\"'\"'/g")
{
	printf '#!/bin/sh\nset -eu\n'
	printf "root=\${ZZPI_INSTALL_ROOT:-'%s'}\\n" "$quoted_root"
	printf '%s\n' 'version=$(cat "$root/current-version")' \
		'export ZZPI_INSTALL_ROOT="$root"' \
		'exec "$root/versions/$version/zzpi" "$@"'
} > "$bin_dir/zzpi"
chmod +x "$bin_dir/zzpi" "$root/versions/$version/zzpi"
printf 'Installed zzpi %s at %s\n' "$version" "$bin_dir/zzpi"

case ":${PATH:-}:" in *":$bin_dir:"*) ;; *)
	echo "Add to PATH: export PATH=\"$bin_dir:\$PATH\""
	case ${SHELL:-} in *zsh) profile=$HOME/.zprofile;; *bash) profile=$HOME/.bashrc;; *) profile=$HOME/.profile;; esac
	marker='# Added by zzpi installer'
	if [ ! -f "$profile" ] || ! grep -qF "$marker" "$profile"; then
		printf '\n%s\nexport PATH="%s:$PATH"\n' "$marker" "$bin_dir" >> "$profile"
		echo "Added $bin_dir to $profile"
	fi
;; esac
