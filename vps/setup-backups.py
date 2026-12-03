#!/usr/bin/env python3
"""Install bounded backups; the baseline is created once and made immutable."""
import fcntl
import os
from pathlib import Path
import shutil
import subprocess

ROOT = Path('/opt/epiphany')
DIRECTORY = Path('/var/backups/epiphany')


def run(*args):
    subprocess.run(args, check=True)


def main():
    if os.geteuid() != 0:
        raise RuntimeError('Run as root')
    os.umask(0o077)
    release = (ROOT / 'current').resolve(strict=True)
    if release.parent != (ROOT / 'releases').resolve(strict=True):
        raise RuntimeError('Unexpected current release')
    files = Path(__file__).resolve().parent
    if files != release / 'vps':
        raise RuntimeError('Run the reviewed installer from the current release')
    with (ROOT / '.deploy.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        run('/usr/bin/node', str(files / 'daily-backup.mjs'), '--initialize-baseline')
        baseline = DIRECTORY / 'baseline.sqlite'
        # Immutable protects against rename/unlink too; chmod alone does not.
        run('chattr', '+i', str(baseline))
        flags = subprocess.check_output(['lsattr', '-d', str(baseline)], text=True).split()[0]
        if 'i' not in flags:
            raise RuntimeError('Baseline immutability was not confirmed')
        run('systemd-analyze', 'calendar', '*-*-* 00:00:00 Asia/Tashkent')
        for name in ('epiphany-backup.service', 'epiphany-backup.timer'):
            destination = Path('/etc/systemd/system') / name
            shutil.copyfile(files / name, destination)
            os.chown(destination, 0, 0)
            destination.chmod(0o644)
        # The SSH entry point is a separately installed copy, not the release file.
        installer = Path('/usr/local/sbin/epiphany-deploy')
        if not installer.is_file() or installer.is_symlink():
            raise RuntimeError('Existing deployment entry point not found')
        candidate = installer.with_name('.epiphany-deploy-next')
        shutil.copyfile(files / 'deploy.py', candidate)
        os.chown(candidate, 0, 0)
        candidate.chmod(0o755)
        candidate.replace(installer)
        run('systemctl', 'daemon-reload')
        run('systemctl', 'enable', 'epiphany-backup.timer')
        run('systemctl', 'restart', 'epiphany-backup.timer')
    print('Protected baseline and verified latest backup ready; schedule: midnight Asia/Tashkent.')
    print('Legacy archives were retained for separately approved cleanup.')


if __name__ == '__main__':
    main()
