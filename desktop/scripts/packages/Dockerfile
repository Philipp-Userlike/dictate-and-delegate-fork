# The tools that make the Windows installer and the Linux packages (scripts/package.js), each from
# the distribution: NSIS, rpmbuild, dpkg-deb, mksquashfs.
FROM ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      nsis rpm dpkg squashfs-tools xz-utils zstd desktop-file-utils \
    && rm -rf /var/lib/apt/lists/*
