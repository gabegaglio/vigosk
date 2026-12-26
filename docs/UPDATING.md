# Updating a vigosk fleet with an AI agent

A playbook for any AI agent with a shell on the hub and SSH to the other
machines. Humans can follow it too. Without SSH to a node, give the user that
node's commands to run and wait for the output.

Ask it something like:

> Read docs/UPDATING.md and update vigosk on my hub and all my nodes to the
> newest version. Show me the plan before you change anything.

There is no auto-update. The hub cannot push code to agents, by design, so
each machine is updated over your own SSH access.

## Rules for the agent

1. **Look first, then show a plan, then wait for a yes.** The plan names the
   target version, every machine and service to be restarted, and the rollback.
2. **Hub first, then one node, then the rest one at a time.** Stop at the first
   machine that doesn't come back.
3. **Keep what's there:** settings, pairings, privileged mode, listen address,
   firewall rules, local code edits. Updating never needs a new join code.
4. **Never print secrets.** `/var/lib/vigosk-hub`, `/etc/vigosk-agent` and join
   codes hold keys. Copy them if needed, don't display them.
5. **A running service is not proof.** An update worked when the hub shows the
   node `online` with fresh data.
6. **Variables may not survive between commands.** If your tool starts a fresh
   shell each time, set `SHARE`, `BASE`, `B`, `NODE` and `D` again, with their
   real values, in every command that uses them.

## 1. Discover

On the hub:

```bash
systemctl cat vigosk-hub vigosk-metrics 2>/dev/null | grep -E '^(ExecStart|Environment)='
sudo vigosk hub status            # nodes and their state
```

`ExecStart` shows the install directory. Use it as `SHARE` everywhere below
(usually `/usr/local/share/vigosk`, or a git checkout such as `/opt/vigosk`).
If there is no `vigosk-metrics` unit, find what serves the dashboard:
`ps -eo user,args | grep '[m]etrics.py'`.

```bash
SHARE=/usr/local/share/vigosk
BASE=http://127.0.0.1:8765        # the dashboard, adjust if the port differs
git -C "$SHARE" status --short    # prints changes, or an error if not a checkout
```

Save this as `fleet-check.sh`. It is the before and after picture. If the
port differs, run it as `BASE=http://127.0.0.1:PORT sh fleet-check.sh`:

```bash
curl -fsS "${BASE:-http://127.0.0.1:8765}/api/fleet" | python3 -c '
import json, sys
d = json.load(sys.stdin)
print("hub", d["hub"].get("version"), d["hub"].get("error") or "ok")
for n in d["nodes"]:
    print(n["name"], n["status"], "agent", (n.get("sys") or {}).get("agent"),
          "last data", n.get("age"), "s ago")'
```

On each node:

```bash
sha256sum /usr/local/bin/vigosk-agent
ls /etc/systemd/system/vigosk-agent.service.d/ 2>/dev/null   # privileged.conf = privileged mode
```

Compare **checksums, not only version numbers**. Two builds of `main` can carry
the same version. The node running the hub has no agent of its own.

## 2. Choose the version

```bash
curl -fsS https://api.github.com/repos/gabegaglio/vigosk/releases/latest | grep '"tag_name"'
```

- **Latest release is newer than what runs:** use it, and name it explicitly.
- **Latest release is older** (the fleet runs `main`): don't install `latest`,
  it would be a downgrade. Stay put, or use `main` if the user wants it.
- Multi-node needs 0.2.0 or newer. The first such release is 0.2.2.

Read the release notes, or `git log` between the two versions, and tell the
user about anything that changes settings, ports or what agents send.

## 3. Back up

On the hub, as root:

```bash
umask 077; B=/root/vigosk-backup-$(date +%F-%H%M%S); mkdir "$B"
tar -czf "$B/share.tgz" -C "$SHARE" .                       # code + vigosk-config.json
tar -czf "$B/hub-state.tgz" -C /var/lib/vigosk-hub/ .       # certificate + pairings (secret)
cp -a /etc/systemd/system/vigosk-* "$B"/
```

If the settings file is elsewhere (`VIGOSK_CONFIG`, or
`~/.config/vigosk/config.json`), copy it too. On each node, as root:

```bash
cp -a /usr/local/bin/vigosk-agent "/root/vigosk-agent.bak-$(date +%F-%H%M%S)"
```

## 4. Update the hub

**Installed with the installer.** Put the variable on the `sh` side of the
pipe, otherwise it is ignored. Use the version you chose (a release number, or `main`):

```bash
curl -fsSL https://raw.githubusercontent.com/gabegaglio/vigosk/main/install.sh | sudo env VIGOSK_VERSION=0.2.2 sh
```

If the install isn't under `/usr/local`, add `VIGOSK_PREFIX=<prefix>`.

**Git checkout.** If `git status` shows edits, stop and ask the user. Don't
stash, reset or overwrite them.

```bash
git -C "$SHARE" pull --ff-only
```

Then restart what is running, and check:

```bash
python3 -m py_compile "$SHARE"/metrics.py "$SHARE"/fleet.py "$SHARE"/agent/vigosk_agent.py &&
  sudo systemctl restart vigosk-hub && sudo systemctl restart vigosk-metrics
sleep 15; sh fleet-check.sh
```

- Don't run `vigosk hub enable` just to update. It rewrites the service file,
  and without the original `--port`, `--listen` and `--advertise` it resets them.
  Run it, with those options, only if `systemd/vigosk-hub.service` changed.
- Old agents normally keep reporting to a newer hub. If one is refused, its log
  says which side to upgrade.
- The six-minute graphs start again after a hub restart.

## 5. Update the nodes

Send every node the hub's own copy, so the whole fleet runs identical code.
Do one node completely before starting the next. From the hub:

```bash
NODE=root@192.0.2.20
D=$(ssh "$NODE" mktemp -d)
scp "$SHARE"/agent/install.sh "$SHARE"/agent/vigosk_agent.py "$SHARE"/agent/vigosk-agent* "$NODE:$D/"
ssh "$NODE" "sh $D/install.sh --from-dir $D"                  # normal node
# ssh "$NODE" "sh $D/install.sh --from-dir $D --privileged"   # only if it had privileged.conf
```

No join code: the installer sees the existing pairing, keeps it and restarts
the agent. It replaces the service file, so put custom options (such as
`--no-procs`) back afterwards, ideally as a systemd drop-in.

Check before moving on:

```bash
sha256sum "$SHARE"/agent/vigosk_agent.py; ssh "$NODE" sha256sum /usr/local/bin/vigosk-agent   # must match
sleep 15; sh fleet-check.sh       # online, last data a few seconds ago
```

If a node is powered off, skip it and list it in the report.

## 6. Reload the screens

Open dashboards keep the old page until reloaded. Press `F5` or restart the
kiosk browser. With `VIGOSK_KIOSK_DEVTOOLS=1` the agent can send
`Page.reload` over `127.0.0.1:9222`. Layout and theme are kept.

## 7. If something breaks

| Symptom | Do this |
| ------- | ------- |
| node `offline` | `journalctl -u vigosk-agent -n 30 --no-pager` on the node |
| hub won't start | `journalctl -u vigosk-hub -n 30 --no-pager` on the hub |
| `unsupported sample schema` | update the side the message names |
| dashboard looks old or half-updated | reload the page, then restart `vigosk-metrics` |
| pairing refused | check the clock and hub address first. Use `vigosk node rekey` only if the user agrees |

Roll back a node (use the backup's real name):

```bash
install -m 0755 /root/vigosk-agent.bak-DATE /usr/local/bin/vigosk-agent && systemctl restart vigosk-agent
```

Roll back the hub, with `B` set to the backup directory:

```bash
tar -xzf "$B/share.tgz" -C "$SHARE" && systemctl restart vigosk-hub vigosk-metrics
```

Restore `hub-state.tgz` only if the pairings themselves were damaged.

## 8. Report

Tell the user: old and new version, each machine's result, anything skipped,
where the backups are and how to roll back. Offer to delete old backups later,
don't do it unasked.
