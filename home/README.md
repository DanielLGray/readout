# Readout at home

Run Readout on a Raspberry Pi or your own Linux computer instead of on GitHub. It works on Raspberry Pi OS
Lite (64-bit, Trixie), Linux Mint 22 or newer, Ubuntu 24.04 or newer, and Debian 12 or newer. Every job runs on time there, with no GitHub schedule running hours late or skipping. Your phone
reaches the computer privately through Tailscale, and nothing about you is on the internet.

The Pi or computer needs to stay on and online. When it's off, Readout shows what's already on your phone,
and when it's back, the jobs it missed run straight away.

## On a Raspberry Pi (the better choice)

A Pi is the better home for Readout. It uses a few watts, makes no noise, stays on, and leaves your own
computer free to sleep or be switched off. Any Pi that runs the 64-bit system will do: a Pi 3 (3A+
included), 4, 5, 400 or Zero 2 W. With less than 1 GB of memory (the 3A+ and Zero 2 W have 512 MB),
Readout's jobs take turns, one at a time: each fits on its own, and a job that has to wait says so in
its log.

1. On your Mac, open **Raspberry Pi Imager**. Choose your Pi, then **Raspberry Pi OS Lite (64-bit)**
   (under Raspberry Pi OS (other)), then the card.
2. In the customisation step, set the hostname to `readout`, pick a username and password, add your
   Wi-Fi (or plan to plug in Ethernet, which is steadier), and turn on SSH. Write the card.
3. Put the card in the Pi and power it up. After a couple of minutes, in Terminal on your Mac:
   `ssh yourname@readout.local`
4. Run the command below, then follow the iPhone steps.
5. In the Tailscale admin console, open **Machines → readout → Disable key expiry**. Otherwise a server
   has to be signed in again every few months.

A good card (marked A1 or A2) or a USB SSD lasts longest, and the official power supply avoids trouble.
Most Pis have no clock that keeps time while they're off, so after a restart Readout's schedules wait
until the network has set the time. In the first minutes after it starts, the Pi may also be updating
itself; the installer says so and waits for that to finish.

## Set it up

In a terminal on the Pi or computer (over SSH is fine):

```sh
curl -fsSL https://raw.githubusercontent.com/DanielLGray/readout/main/home/install.sh | sudo bash
```

(`wget -qO-` in place of `curl -fsSL` works too. If you'd rather read it first: download it with
`curl -fsSLO` and the same address, look it over, then `sudo bash install.sh`.) Piping it in is safe even on
a shaky connection: nothing runs until the whole script has arrived.

It takes a few minutes and asks two things along the way: your keys (your email for PubMed, and the
optional keys, which you can also add later with `sudo readout keys`), and whether to install
Tailscale. If you say yes, it shows a link to sign in to Tailscale, and then prints Readout's address
(something like `https://readout.tail1234.ts.net/`).

If Tailscale says HTTPS isn't on for your network, open the link it gives (or the Tailscale admin
console → DNS → HTTPS Certificates), turn it on, and run `sudo readout url`.

Then on your iPhone:

1. Install **Tailscale** from the App Store and sign in with the same account. In its settings, turn on
   VPN On Demand so it connects by itself.
2. In your current Readout: **Tune → You → Back up and restore → Back up**. This saves your saved
   papers, teaching points, reading log and settings to a file.
3. Open the new address in Safari, then **Share → Add to Home Screen**, and open Readout from there.
4. **Tune → You → Back up and restore → Restore from a backup**, and pick that file.
5. **Tune → Today → Alerts**: turn notifications on again. The setup goes straight to your computer.
6. Re-enter the keys that live only on the phone, if you use them: the Guardian key and the Alpha Vantage
   key. You no longer need the GitHub token.

Once you're happy with it, GitHub's own schedules can be turned off, so the news isn't fetched twice.

## Day to day

Nothing to do. On the computer:

| Command | What it does |
|---|---|
| `readout status` | each job's last run, how old its data is, and the address for your phone |
| `readout run news` | run a job now (any job: news, feed, explore, important, library, horizon, radar, watch, roads, notify) |
| `readout log news` | a job's last log |
| `readout keys` | set or change the keys (NCBI email and key, TMDB, OpenAlex) |
| `readout url` | put Readout on your devices again, and print its address |
| `readout update` | bring in Readout's latest code now (it checks every hour anyway) |
| `readout reinstall` | run the installer again |
| `readout uninstall` | stop it and remove it (keeps the data and keys; `--purge` removes them too) |

In the app, Tune → You shows **Runs on your computer**. Run now, pull-to-refresh, Apply settings and
notifications all go to the computer there.

## Your hard drive on your iPhone

The Pi can also share a USB hard drive with the iPhone's Files app, at home and, with Tailscale on,
anywhere. It's separate from Readout and optional. Plug the drive into one of the Pi's blue (USB 3)
ports, then on the Pi:

```sh
curl -fsSL https://raw.githubusercontent.com/DanielLGray/readout/main/home/drive.sh | sudo bash
```

It finds the drive, asks you to pick a password for the share, and prints the address. On the iPhone:
**Files → Browse → ⋯ → Connect to Server**, type that address (`smb://readout.….ts.net`), choose
**Registered User**, sign in as `drive` with that password, and open **Drive**.

- **Read-only.** You can open, play and copy anything on it, but nothing on the iPhone or the Pi can change
  or delete its files. Add files by plugging the drive into the Mac, as now; the drive comes back to the Pi
  unchanged.
- **Mac drives work as they are**, with nothing to reformat: Mac OS Extended directly, and APFS through a
  module the script builds for the Pi (a few minutes, the first time). An encrypted APFS drive can't be read
  on Linux; decrypt it in Finder first. exFAT, FAT, NTFS and Linux drives work too.
- **Every file is visible**, including folders that on the Mac belong to your Mac user only, and names with
  characters like `:` or `?` show as they do on the Mac.
- **Only your devices.** The share answers only on your home network and your Tailscale devices, never the
  internet, and needs its own password (not your Pi's).
- **Power.** A small portable drive runs from the Pi with the official power supply; a desktop drive
  with its own power adapter always does. If the drive clicks or disappears, it needs more power than the
  Pi can give: use a powered USB hub.
- If you unplug it, plug it back in and run `sudo mount -a` (or restart the Pi). Run the command again
  to share a different drive or change the password; to undo it, download it (`curl -fsSLO` and the same
  address) and run `sudo bash drive.sh --remove`.

## How it works

- **The jobs** are the same ones GitHub runs (`pipeline/`). `home/jobs.py` mirrors each workflow: its
  due check, its steps, the keys each step may see, its time limit, and the files it may write.
  `tests/test_home.py` checks the two against each other.
- **The schedules** are systemd timers made from the workflows' own cron lines, in UTC. A run the
  computer missed while it was off happens when it's back on. A scheduled run still asks
  `pipeline.due` first, and the heavy PubMed jobs still keep to NCBI's off-peak hours.
- **A user of its own.** Everything runs as a `readout` system user, under systemd's sandboxing. It can
  only write to `/var/lib/readout`, can't see your home folder, and can't gain privileges. This matters
  because the jobs read feeds and pictures from the internet.
- **The web service** (`home/serve.py`) listens only on the computer itself (127.0.0.1:8780). It serves
  the app and a small API for the phone. Tailscale Serve gives it an HTTPS address that only the devices
  signed in to your Tailscale account can open; nothing is opened on your router. Anything that changes
  something needs the app's own request headers, so a web page elsewhere can't start a job through your
  phone.
- **Saves** go into the computer's own git history, on a branch called `home`. Every hour it brings in
  Readout's latest code from GitHub. A data file that both sides changed keeps the computer's copy.
- **Keys** are kept in `/etc/readout/keys.env`, readable only by root and the readout user. Each job
  step gets only the keys its workflow step gets. The notification setup from your phone is kept in
  `/var/lib/readout/push-setup`, readable only by the readout user.

| Where | What |
|---|---|
| `/var/lib/readout/app` | Readout (a clone of this repository) and its data |
| `/var/lib/readout/venv` | its Python packages |
| `/var/lib/readout/state` | each job's latest run and log, for the phone and `readout status` |
| `/etc/readout` | the keys, and where things are (`home.conf`) |
| `/usr/local/lib/readout` | the hourly updater and the timer maker (copies, run as root) |
| `/etc/systemd/system/readout-*` | the web service, the jobs and their timers |

## If something's wrong

- **The phone can't reach it.** Is Tailscale connected on the phone? Run `readout status` on the
  computer, then `sudo readout url`.
- **A job failed.** `readout log <job>` shows why. `readout run <job>` tries again.
- **The jobs aren't running on time.** Check `systemctl list-timers 'readout-*'`.
- **Something else.** `journalctl -u readout-web -u 'readout-job@*' -n 50`.
