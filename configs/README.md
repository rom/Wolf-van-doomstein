# Configuration example

`wolfvandoomstein.json` lists every option with its default value (it is the
output of `wolfvandoomstein -print-config` with production paths). JSON has
no comments: run `wolfvandoomstein -h` for the meaning of each key, its
command line flag and its `WVD_*` environment variable. Keys may be left
out; unknown keys are an error. Check a file with

    wolfvandoomstein -config configs/wolfvandoomstein.json -check-config

`scripts/install.sh` copies it to `/etc/wolfvandoomstein/config.json`.
