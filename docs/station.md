# Windows stations

A station is a Windows PC that runs listed programs (for example Godot and Blender) for nightly. It is not
the [node daemon](nodes.md): a station opens no port. It dials in to nightly over HTTPS, asks for a job,
runs it and uploads the declared output files. The PC side is a separate project (the "Nightly station for
Windows" folder with `station/`, `admin/` and `examples/`); its README lists what it does **not** protect
against. Read that first.

A job is a program **name** from the PC's allowlist plus an array of arguments. There is no shell and no
command string. Whoever can use `nightly station run` can run code on that PC as the station's account,
because Godot and Blender run scripts.

## Enrol a PC

Needs Windows 10 or later, Windows PowerShell 5.1 (with .NET Framework 4.7.1 or later) or PowerShell 7, a
local standard account to run the station in, and the station folders copied to the PC.

At the Windows machine:

1. Check the PC can reach nightly. `Test-NetConnection <nightly-lan-address> -Port 4443` must print
   `TcpTestSucceeded : True`. If it does not, stop: nothing below will work until the network does.
2. Put `station` and `admin` somewhere outside the work folder, for example `C:\station`.
3. Make your own folder, for example `C:\station-config`, and copy `examples\station.json` and
   `examples\allowlist.json` into it.
4. In `allowlist.json`, list each program: full path to the real `.exe` and its hash
   (`(Get-FileHash <file> -Algorithm SHA256).Hash`).
5. In an **administrator** PowerShell, after reading the script:
   `.\admin\Set-StationFirewall.ps1 -Allowlist C:\station-config\allowlist.json`
6. Ask for a code (on any machine with the CLI): `nightly station enrol-code <name>`. It is single use and
   expires after 10 minutes (`--ttl MIN` changes that). It prints the whole command for the next step.
7. In a PowerShell **as the station account**, from the `station` folder, paste that command with your
   token path:
   `.\Enroll-Station.ps1 -Server https://<nightly-lan-address>:4443 -Code <code> -CertSha256 <fingerprint> -TokenFile C:\station-config\token.txt`
8. In `station.json`, set `server` to the same address and `certSha256` to the same fingerprint.
9. `.\Start-Station.ps1 -Settings C:\station-config\station.json`, and leave the window open. Ctrl+C or
   closing it stops the station and any running job.
10. `nightly station list` now shows the PC, when it was last seen and the programs it offers.

If your execution policy blocks local scripts, allow them for that account:
`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`. A copy marked as downloaded also needs
`Get-ChildItem C:\station -Recurse | Unblock-File` (read the files first).

## Use it

```
nightly station run <station> godot --file scene.zip=in/scene.zip --out result.png --out frames/ -- <program arguments>
nightly station jobs [--station <name>]
nightly station show <job>
nightly station log <job> [--stderr]
nightly station fetch <job> [--dir <dir>]
nightly station cancel <job>
nightly station revoke <name>
```

- `run` queues the job and prints its id. The station takes it at its next poll, one job at a time.
- `--file LOCAL[=NAME]` sends a file; `NAME` is its relative path in the job folder.
- `--out` declares what may come back: a file, or a folder ending in `/`. Nothing else is uploaded.
- Everything after `--` reaches the program as written.
- `--timeout SEC` can only shorten the allowlist's `maxSeconds`.
- A job is never sent twice. If the station polls again without a result, the job is marked `lost`.
- `revoke` kills the token at once and cancels the station's open jobs; the agent then exits. To enrol the
  same name again, ask for a new code and delete the old token file on the PC.

The CLI works the same when it forwards to another host: files travel over stdin and stdout.

## The listener

`bin/station-listener.mjs` serves only `/api/station/v1` over TLS, so the panel is not exposed any further.
On first use it (or `enrol-code`) makes a self-signed certificate in `<station dir>/tls`; the station is
given its SHA-256 and accepts no other. Delete that folder to replace it, then set the new fingerprint on
every PC.

| `.env` setting | Default | Meaning |
| --- | --- | --- |
| `NIGHTLY_STATION_BIND` | unset | Address the listener is reached on. Under Docker, setting it makes `scripts/restart-panel.sh` start the listener. Unset when run by hand: `127.0.0.1`. |
| `NIGHTLY_STATION_PORT` | `4443` | Port. |
| `NIGHTLY_STATION_URL` | unset | Address printed by `enrol-code`, for example `https://<nightly-lan-address>:4443`. |
| `NIGHTLY_STATION_DIR` | `data/station` | Certificate, job inputs and results. Docker sets it itself. |
| `NIGHTLY_STATION_MAX_FILE_MB` | `2048` | Largest single file. |
| `NIGHTLY_STATION_MAX_JOB_MB` | `8192` | Inputs of a job, and results of a job. |
| `NIGHTLY_STATION_MAX_FILES` | `5000` | Files per job. |

The CLI and the listener must use the same database and station directory.

## Deploy

1. Update the checkout on the host that holds the database, and on any machine whose `nightly` forwards to it.
2. In that host's `.env`, set `NIGHTLY_STATION_BIND=<its LAN address>` (not `0.0.0.0` on a host that also
   has a public address) and `NIGHTLY_STATION_URL=https://<that address>:4443`.
3. `scripts/restart-panel.sh`. It refuses while a run is active.
4. Check `docker logs nightly-station`: one line with the address and the certificate fingerprint.
5. If the host has a firewall, allow the port from the LAN only.

The database change is additive: the tables `win_station`, `win_code` and `win_job` are created on first use.

Job files are kept until you remove them (`<station dir>/jobs/<job>`); nothing prunes them.

To undo: `scripts/restart-panel.sh` cannot remove the service on its own, so run `docker stop nightly-station`
and take `NIGHTLY_STATION_BIND` out of `.env`.
