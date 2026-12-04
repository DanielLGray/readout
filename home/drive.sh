#!/bin/bash
# Your USB hard drive on your iPhone, from the Raspberry Pi: the Files app opens it at home, and anywhere
# else over Tailscale. It's shared read-only: nothing on the iPhone (or the Pi) can change or delete the
# drive's files. It reads Mac drives (Mac OS Extended, or APFS) as well as exFAT, FAT, NTFS and Linux ones.
#
#   curl -fsSL https://raw.githubusercontent.com/DanielLGray/readout/main/home/drive.sh | sudo bash
#
# Plug the drive into one of the Pi's blue (USB 3) ports first. Run it again to pick another drive or change
# the password; "sudo bash drive.sh --remove" (from a copy: curl -fsSLO and the same address) undoes it all.
# The drive itself is never written to.
#
# Everything is inside main(), run on the very last line, so a download cut short runs nothing.
main() {
set -euo pipefail
cd /
export LC_ALL=C.UTF-8 DEBIAN_FRONTEND=noninteractive

DISK=/mnt/drive-disk               # the drive, mounted read-only
SHARE=/srv/drive                   # the same files, each one readable by the share's user (see below)
SUSER=drive                        # the name the iPhone signs in with
SMBCONF=/etc/samba/smb.conf
OURCONF=/etc/samba/drive.conf
FSTAB=/etc/fstab
# APFS needs a module that isn't in the Pi's kernel: this exact release, checked by its commit
APFS_REPO=https://github.com/linux-apfs/linux-apfs-rw
APFS_TAG=v0.3.22
APFS_COMMIT=80f5db04ecd3b240fee4c67829a5b5465f11f63f

[ "$(id -u)" -eq 0 ] || die "run it with sudo"
if [ "${1:-}" = --remove ]; then remove; return; fi
tty_ok || die "it asks which drive to share and for a password: run it in a terminal (over SSH is fine)"
command -v systemctl >/dev/null || [ -n "${DRIVE_SKIP_SYSTEMD:-}" ] || die "this needs systemd (Raspberry Pi OS has it)"

say "1/5  Finding the drive"
local found dev fstype uuid size label n line
found=$(candidates)
[ -n "$found" ] || die "no drive found. Plug it into one of the Pi's blue USB ports, wait a few seconds, and run
  this again. What the Pi sees now:
$(lsblk -o NAME,SIZE,FSTYPE,LABEL,TRAN 2>/dev/null | sed 's/^/    /')"
n=$(grep -c . <<<"$found")
if [ "$n" -eq 1 ]; then
  line=$found
else
  echo "  More than one could be shared:"
  awk -F'\t' '{printf "    %d. %s (%s, %s) %s\n", NR, ($5 == "" ? "untitled" : $5), $4, kind($2), $1}
              function kind(t) { return t == "hfsplus" ? "Mac OS Extended" : t == "apfs" ? "APFS" : t }' <<<"$found"
  read -r -p "  Which one? [1-$n] " pick < /dev/tty || pick=""
  [[ $pick =~ ^[0-9]+$ ]] && [ "$pick" -ge 1 ] && [ "$pick" -le "$n" ] || die "no drive picked"
  line=$(sed -n "${pick}p" <<<"$found")
fi
IFS=$'\t' read -r dev fstype uuid size label <<<"$line"
echo "  ${label:-untitled}: $size, $(kind "$fstype") ($dev)"
[ -n "$uuid" ] || die "$dev has no UUID to find it by after a restart"

say "2/5  Packages: Samba (the file sharing the iPhone speaks) and bindfs"
if [ -z "${DRIVE_SKIP_APT:-}" ]; then
  wait_clock
  apt_get update -qq
  apt_get install -y -qq samba bindfs >/dev/null
fi
[ "$fstype" = apfs ] && apfs_module

say "3/5  The drive, read-only, in $DISK"
id "$SUSER" >/dev/null 2>&1 || useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$SUSER"
# let go of it wherever it's mounted now (by hand, or by an earlier run)
mountpoint -q "$SHARE" && umount "$SHARE"
while findmnt -n --source "$dev" >/dev/null 2>&1; do umount "$dev"; done
mountpoint -q "$DISK" && umount "$DISK"
install -d -m 0755 "$DISK"
install -d -m 0000 "$SHARE"        # unreadable while nothing is mounted, so a missing drive isn't an empty folder
local mtype=$fstype
[ "$fstype" = ntfs ] && mtype=ntfs3
# Mac drives keep their Mac owner (usually user 501) and some folders only that owner can open; bindfs shows
# every file as the share's user's, readable, without changing anything on the drive
local tmp
tmp=$(mktemp)
awk -v a="$DISK" -v b="$SHARE" '$0 == "# the hard drive, shared read-only (home/drive.sh)" {next} $2 == a || $2 == b {next} {print}' "$FSTAB" > "$tmp"
cat >> "$tmp" <<EOF
# the hard drive, shared read-only (home/drive.sh)
UUID=$uuid $DISK $mtype ro,nodev,nosuid,noexec,nofail,noatime,x-systemd.device-timeout=30s 0 0
$DISK $SHARE fuse.bindfs ro,nodev,nosuid,allow_other,force-user=$SUSER,force-group=$SUSER,perms=a+rX,nofail,x-systemd.requires-mounts-for=$DISK 0 0
EOF
cat "$tmp" > "$FSTAB"; rm -f "$tmp"
sysd daemon-reload
if ! mount "$DISK"; then
  [ "$fstype" = apfs ] && die "the APFS drive didn't mount. If it's encrypted (a password in Finder), Linux can't
  read it: on the Mac, select it in Finder, then File → Decrypt, and run this again."
  die "the drive didn't mount (above: what went wrong)"
fi
mount "$SHARE"
echo "  $(find "$SHARE" -mindepth 1 -maxdepth 1 2>/dev/null | wc -l) items at the top, $(df -h --output=used "$DISK" | tail -1 | tr -d ' ') used"

say "4/5  The share, and its password"
cat > "$OURCONF" <<EOF
# The hard drive, for the iPhone's Files app (written by home/drive.sh; drive.sh --remove takes it away)
[global]
   server min protocol = SMB2_10
   disable netbios = yes
   smb ports = 445
   # only this home network and your own devices on Tailscale: never the internet
   hosts allow = 127.0.0.1 ::1 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 fd7a:115c:a1e0::/48 fe80::/10 fc00::/7
   hosts deny = ALL
   map to guest = never
   # Mac file names (with : ? * and the like, kept as they are on the drive) and details, as Apple's
   # devices expect them. (Samba allows no comment after a value: notes go on lines of their own.)
   vfs objects = catia fruit streams_xattr
   fruit:metadata = stream
   fruit:encoding = native
   fruit:model = MacSamba
   fruit:nfs_aces = no
   fruit:veto_appledouble = no

[Drive]
   path = $SHARE
   comment = ${label:-The hard drive}
   read only = yes
   valid users = $SUSER
   force user = $SUSER
   browseable = yes
   wide links = no
EOF
if ! grep -qxF "include = $OURCONF" "$SMBCONF"; then
  [ -z "$(tail -c1 "$SMBCONF")" ] || echo >> "$SMBCONF"       # it ends with a line break first
  printf '# the hard drive (home/drive.sh)\ninclude = %s\n' "$OURCONF" >> "$SMBCONF"
fi
testparm -s "$SMBCONF" >/dev/null 2>&1 || { testparm -s "$SMBCONF" >/dev/null; die "Samba's settings don't check out (above)"; }
if pdbedit -L -u "$SUSER" >/dev/null 2>&1 && ! ask "  Keep the password the iPhone already uses?" y; then
  set_password
elif ! pdbedit -L -u "$SUSER" >/dev/null 2>&1; then
  set_password
fi
sysd disable --now nmbd.service >/dev/null 2>&1 || true      # the old Windows name service: not needed
sysd enable smbd.service >/dev/null 2>&1 || true
sysd restart smbd.service

say "5/5  On your iPhone"
local host
host=""
if command -v tailscale >/dev/null && tailscale status >/dev/null 2>&1; then
  host=$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))' 2>/dev/null || true)
fi
if [ -z "$host" ]; then
  host=$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -m1 -E '^[0-9]+\.' || hostname)
  echo "  (Tailscale isn't set up here, so this address works only at home: run sudo readout url, then this again)"
fi
cat <<EOF
  Files → Browse → ⋯ (top right) → Connect to Server, type  smb://$host  and tap Connect.
  Choose Registered User: name  $SUSER  and the password you just set, then open "Drive". The Pi stays
  under Shared in Browse from then on; with Tailscale on, it opens away from home too.

  It's read-only: you can open, play and copy anything from it, but not change it. To add files, plug the
  drive into the Mac. If you unplug it from the Pi, plug it back in and run: sudo mount -a
EOF
}

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }
tty_ok() { { : < /dev/tty; } 2>/dev/null; }
ask() {                                            # ask "question" y|n (the default)
  local a
  read -r -p "$1 [$([ "$2" = y ] && echo Y/n || echo y/N)] " a < /dev/tty || a=""
  [[ ${a:-$2} =~ ^[Yy] ]]
}
sysd() { if [ -n "${DRIVE_SKIP_SYSTEMD:-}" ]; then return 0; else systemctl "$@"; fi; }
kind() { case "$1" in hfsplus) echo "Mac OS Extended" ;; apfs) echo APFS ;; *) echo "$1" ;; esac; }

# USB drives that hold a file system and aren't the Pi's own system disk, one per line:
# device, type, UUID, size, label (tab-separated). DRIVE_DEVICE names one instead (for testing).
candidates() {
  lsblk -J -o PATH,FSTYPE,UUID,SIZE,LABEL,TRAN,TYPE,MOUNTPOINTS | python3 -c '
import json, os, shlex, subprocess, sys
want = os.environ.get("DRIVE_DEVICE", "")
def probe(n):                                     # lsblk knows only what udev has noted: ask blkid otherwise
    if n.get("fstype"):
        return
    r = subprocess.run(["blkid", "-o", "export", n["path"]], capture_output=True, text=True)
    got = {k: (shlex.split(v) or [""])[0] for k, v in (l.split("=", 1) for l in r.stdout.splitlines() if "=" in l)}
    n["fstype"], n["uuid"], n["label"] = got.get("TYPE"), got.get("UUID"), got.get("LABEL")
KINDS = {"hfsplus", "apfs", "exfat", "vfat", "ntfs", "ext4", "ext3", "ext2", "btrfs", "xfs"}
SYSTEM = {"/", "/boot", "/boot/firmware"}
def nodes(n):
    yield n
    for c in n.get("children") or []:
        yield from nodes(c)
for disk in json.load(sys.stdin)["blockdevices"]:
    every = list(nodes(disk))
    if any(m in SYSTEM for n in every for m in (n.get("mountpoints") or [])):
        continue                                  # the disk the Pi runs from
    for n in every:
        if want:
            if n["path"] != want:
                continue
        elif disk.get("tran") != "usb":
            continue
        probe(n)
        if n.get("fstype") not in KINDS or (n.get("fstype") == "vfat" and (n.get("label") or "").upper() == "EFI"):
            continue                              # not a file system, or a Mac drive'"'"'s small start-up partition
        print("\t".join([n["path"], n["fstype"], n.get("uuid") or "", n.get("size") or "", n.get("label") or ""]))
'
}

set_password() {
  local p1 p2
  echo "  A password for the share, at least 8 characters (the iPhone remembers it). It's only for this."
  while :; do
    read -r -s -p "  Password: " p1 < /dev/tty || die "no password"; echo
    read -r -s -p "  Again: " p2 < /dev/tty || die "no password"; echo
    if [ "$p1" != "$p2" ]; then echo "  Those didn't match; once more."
    elif [ "${#p1}" -lt 8 ]; then echo "  That's under 8 characters; once more."
    else break; fi
  done
  printf '%s\n%s\n' "$p1" "$p1" | smbpasswd -a -s "$SUSER" >/dev/null
  smbpasswd -e "$SUSER" >/dev/null
}

# The APFS module, built for this Pi's kernel (and rebuilt by DKMS when the kernel is updated)
apfs_module() {
  modprobe apfs 2>/dev/null && return 0
  echo "  APFS needs a module the Pi's kernel doesn't have: building it (a few minutes)."
  local flavour src ver=${APFS_TAG#v}
  flavour=$(uname -r | sed -n 's/.*+rpt-//p')      # rpi-v8 on a Pi 4, rpi-2712 on a Pi 5
  [ -n "${DRIVE_SKIP_APT:-}" ] || apt_get install -y -qq dkms git "linux-headers-${flavour:-$(dpkg --print-architecture)}" >/dev/null
  [ -e "/lib/modules/$(uname -r)/build" ] || die "the Pi has a newer system waiting to start. Run: sudo apt full-upgrade, then
  sudo reboot, then this again."
  src=/usr/src/linux-apfs-rw-$ver
  [ -d "$src/.git" ] || git clone --quiet --depth 1 --branch "$APFS_TAG" "$APFS_REPO" "$src"
  [ "$(git -C "$src" rev-parse HEAD)" = "$APFS_COMMIT" ] || die "the APFS module's code isn't the expected release ($src)"
  dkms status -m linux-apfs-rw -v "$ver" | grep -q . || dkms add -m linux-apfs-rw -v "$ver" >/dev/null
  dkms install -m linux-apfs-rw -v "$ver" >/dev/null || die "the APFS module didn't build for this kernel ($(uname -r))"
  modprobe apfs
}

remove() {
  local tmp
  mountpoint -q "$SHARE" && umount "$SHARE"
  mountpoint -q "$DISK" && umount "$DISK"
  tmp=$(mktemp)
  awk -v a="$DISK" -v b="$SHARE" '$0 == "# the hard drive, shared read-only (home/drive.sh)" {next} $2 == a || $2 == b {next} {print}' "$FSTAB" > "$tmp"
  cat "$tmp" > "$FSTAB"; rm -f "$tmp"
  if [ -f "$SMBCONF" ]; then
    grep -vxF -e "include = $OURCONF" -e "# the hard drive (home/drive.sh)" "$SMBCONF" > "$SMBCONF.new" || true
    cat "$SMBCONF.new" > "$SMBCONF"; rm -f "$SMBCONF.new"
  fi
  rm -f "$OURCONF"
  command -v smbpasswd >/dev/null && smbpasswd -x "$SUSER" >/dev/null 2>&1 || true
  id "$SUSER" >/dev/null 2>&1 && userdel "$SUSER"
  rmdir "$SHARE" "$DISK" 2>/dev/null || true
  sysd daemon-reload || true
  sysd try-restart smbd.service || true
  echo "Removed: the share, its password and its settings. The drive and its files are as they were."
}

# apt-get, waiting while the system's own updater has apt busy (as in install.sh)
apt_get() {
  local i err rc
  err=$(mktemp)
  for i in $(seq 120); do
    rc=0; apt-get -o DPkg::Lock::Timeout=600 "$@" 2>"$err" || rc=$?
    if [ "$rc" -eq 0 ] || ! grep -qE "Could not get lock|Unable to lock" "$err"; then
      cat "$err" >&2; rm -f "$err"; return "$rc"
    fi
    [ "$i" -eq 1 ] && echo "  Waiting for the system's own software update to finish (up to 10 minutes)..."
    sleep 5
  done
  cat "$err" >&2; rm -f "$err"; return 1
}

# a Pi has no clock that keeps time while it's off: apt turns lists down as "not valid yet" until it's set
wait_clock() {
  local i
  command -v timedatectl >/dev/null || return 0
  [ "$(timedatectl show -p NTP --value 2>/dev/null)" = yes ] || return 0
  for i in $(seq 40); do
    [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" = yes ] && return 0
    [ "$i" -eq 1 ] && echo "  Waiting for the clock to be set from the internet..."
    sleep 3
  done
}

main "$@"
