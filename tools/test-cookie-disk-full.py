#!/usr/bin/env python3
"""Run the cookie service on a small, isolated tmpfs to provoke SQLITE_FULL."""

from contextlib import closing
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time


PROFILE = Path("/tmp/profile")
DATABASE = PROFILE / "cookies.sqlite"
FILLER = PROFILE / "filler"
PROFILE_BYTES = 16 * 1024 * 1024

SETUP = """
const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const profile = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
profile.initWithPath("/tmp/profile");
Services.dirsvc.QueryInterface(Ci.nsIDirectoryService).registerProvider({
  getFile(property, persistent) {
    persistent.value = true;
    return ["ProfD", "ProfLD", "ProfDS", "ProfLDS"].includes(property)
      ? profile.clone()
      : null;
  },
  QueryInterface: ChromeUtils.generateQI(["nsIDirectoryServiceProvider"]),
});
Services.prefs.setIntPref("network.cookie.db.flushIntervalMs", 10);
Services.obs.notifyObservers(null, "profile-do-change");
Services.obs.notifyObservers(null, "profile-after-change");
function add(name, value) {
  Services.cookies.add("test.example", "/", name, value, false, false, false,
    Date.now() + 600000, {}, Ci.nsICookie.SAMESITE_LAX, Ci.nsICookie.SCHEME_HTTP);
}
function signal(name) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath("/tmp/" + name);
  file.create(Ci.nsIFile.NORMAL_FILE_TYPE, 0o600);
}
function signalled(name) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath("/tmp/" + name);
  return file.exists();
}
function addAndWait(name) {
  let saved = false;
  const observer = () => { saved = true; };
  Services.obs.addObserver(observer, "cookie-saved-on-disk");
  add(name, "durable");
  Services.tm.spinEventLoopUntil("wait for durable cookie", () => saved);
  Services.obs.removeObserver(observer, "cookie-saved-on-disk");
}
function waitFor(name) {
  let done = false;
  function poll() {
    done = signalled(name);
    if (!done) {
      setTimeout(poll, 20);
    }
  }
  poll();
  if (!done) {
    Services.tm.spinEventLoopUntil("wait for test driver", () => done);
  }
}
"""

EXERCISE = """
addAndWait("before");
let saved = false;
Services.obs.addObserver(() => { saved = true; }, "cookie-saved-on-disk");
signal("ready");
waitFor("fill");
for (let i = 0; i < 120; ++i) {
  add("large-" + i, "x".repeat(3000));
}
function clearAndAdd() {
  Services.cookies.removeAll();
  if (Services.cookies.cookies.length) {
    throw new Error("Clear All did not empty the live cookie store");
  }
  add("after", "saved after clearing");
}
if (clearWhileFull) {
  waitFor("clear");
  clearAndAdd();
  signal("cleared");
}
if (shutdownWhileFull) {
  waitFor("shutdown");
  let closed = false;
  Services.obs.addObserver(() => { closed = true; }, "cookie-db-closed");
  Services.obs.notifyObservers(null, "profile-before-change");
  Services.tm.spinEventLoopUntil("wait for cookie database shutdown", () => closed);
} else {
  waitFor("release");
  if (clearCookies && !clearWhileFull) {
    clearAndAdd();
  }
  Services.tm.spinEventLoopUntil("wait for recovery to commit", () => saved);
  signal("recovered");
  Services.obs.notifyObservers(null, "profile-before-change");
}
"""

VERIFY = """
const names = Services.cookies.cookies.map(cookie => cookie.name);
if (shutdownWhileFull) {
  if (!names.includes("before") || names.includes("large-119")) {
    throw new Error("Shutdown on a full disk did not retain the last committed cookie state");
  }
  addAndWait("after");
} else if (clearCookies) {
  if (names.includes("before") || names.includes("large-119") || !names.includes("after")) {
    throw new Error("Clear All and subsequent writes did not persist across restart");
  }
} else if (!names.includes("before") || !names.includes("large-119")) {
  throw new Error("The last committed cookie and the retried batch must both survive");
}
Services.obs.notifyObservers(null, "profile-before-change");
"""


def wait_for(predicate, process, message):
    end = time.monotonic() + 18
    while not predicate() and process.poll() is None and time.monotonic() < end:
        time.sleep(0.025)
    if not predicate():
        raise RuntimeError(message)


def fill_disk():
    room = os.statvfs(PROFILE)
    with FILLER.open("wb") as filler:
        os.posix_fallocate(filler.fileno(), 0, room.f_bavail * room.f_frsize)
    if os.statvfs(PROFILE).f_bavail:
        raise RuntimeError("The test filesystem still has free blocks")


def check_database(inode):
    if not DATABASE.exists() or DATABASE.stat().st_ino != inode:
        raise AssertionError("SQLITE_FULL moved or replaced the cookie database")
    if Path(str(DATABASE) + ".bak").exists():
        raise AssertionError("SQLITE_FULL started a cookie database rebuild")


def run_runtime(process_args, env, case):
    clear = case in ("clear", "clear-full")
    clear_while_full = case == "clear-full"
    shutdown_while_full = case == "shutdown"
    setup = SETUP + f"const clearCookies = {str(clear).lower()};\n"
    setup += f"const clearWhileFull = {str(clear_while_full).lower()};\n"
    setup += f"const shutdownWhileFull = {str(shutdown_while_full).lower()};\n"
    error = Path("/tmp/cookie-error.log")
    with error.open("w") as log:
        with subprocess.Popen(process_args + [setup + EXERCISE], env=env, stderr=log) as proc:
            try:
                wait_for(Path("/tmp/ready").exists, proc, "Could not save the seed cookie")
                inode = DATABASE.stat().st_ino
                fill_disk()
                Path("/tmp/fill").touch()

                def write_error_logged():
                    return bool(re.search(r"Error 13\b|Transaction failed to commit", error.read_text(errors="replace")))

                wait_for(write_error_logged, proc, "No cookie write error on the full filesystem")
                check_database(inode)
                def disk_full_errors():
                    return len(re.findall(r"Error 13\b", error.read_text(errors="replace")))

                if not disk_full_errors():
                    raise AssertionError("The storage callback hid the SQLite disk-full code")
                if clear_while_full:
                    Path("/tmp/clear").touch()
                    wait_for(Path("/tmp/cleared").exists, proc, "Clear All did not run while full")
                if case == "batch":
                    wait_for(lambda: disk_full_errors() >= 2, proc,
                             "The still-full database did not receive a retry")
                    check_database(inode)
                if shutdown_while_full:
                    Path("/tmp/shutdown").touch()
                else:
                    FILLER.unlink()
                    Path("/tmp/release").touch()
                    wait_for(Path("/tmp/recovered").exists, proc, "Cookie writes did not recover after freeing space")
                proc.wait(timeout=10)
                if proc.returncode:
                    raise RuntimeError(f"Cookie test process exited with {proc.returncode}")
                check_database(inode)
            finally:
                FILLER.unlink(missing_ok=True)
                if proc.poll() is None:
                    proc.kill()

    subprocess.run(process_args + [setup + VERIFY], env=env, check=True, timeout=15)
    print(f"{case}: disk-full recovery passed")


def run_migration(process_args, env):
    def visit(script):
        close = 'Services.obs.notifyObservers(null, "profile-before-change");'
        subprocess.run(process_args + [SETUP + script + close], env=env, check=True, timeout=15)

    visit('addAndWait("before");')
    with closing(sqlite3.connect(DATABASE, isolation_level=None)) as db:
        db.execute("PRAGMA journal_mode = DELETE")
        db.execute("ALTER TABLE moz_cookies DROP COLUMN updateTime")
        db.execute("PRAGMA user_version = 16")
    inode = DATABASE.stat().st_ino

    fill_disk()
    try:
        visit("void Services.cookies.cookies;")
        check_database(inode)
    finally:
        FILLER.unlink(missing_ok=True)

    visit("""
if (!Services.cookies.cookies.some(cookie => cookie.name == "before")) {
  throw new Error("The cookie did not survive a disk-full startup migration");
}
""")
    with closing(sqlite3.connect(DATABASE)) as db:
        if db.execute("PRAGMA user_version").fetchone() != (17,):
            raise AssertionError("Migration did not resume once disk space was available")
    check_database(inode)
    print("Disk-full startup preserved schema 16 cookies and migration succeeded on reopening")


def run_test(shell, app, case):
    fs = os.statvfs(PROFILE)
    if fs.f_blocks * fs.f_frsize != PROFILE_BYTES or any(PROFILE.iterdir()):
        raise RuntimeError("Expected a fresh, size-limited test filesystem")
    process_args = [shell, "-g", app, "-a", str(Path(app) / "browser"), "-e"]
    env = dict(os.environ, LD_LIBRARY_PATH=app, MOZ_LOG="cookie:3")
    if case == "migration":
        run_migration(process_args, env)
    else:
        run_runtime(process_args, env, case)


def main():
    if len(sys.argv) == 5 and sys.argv[1] == "--isolated":
        run_test(*sys.argv[2:])
        return
    cases = ("batch", "clear", "clear-full", "shutdown", "migration")
    if len(sys.argv) not in (3, 4) or (len(sys.argv) == 4 and sys.argv[3] not in cases):
        raise SystemExit(f"Usage: {sys.argv[0]} XPCSHELL WATERFOX_PACKAGE_DIRECTORY [{'|'.join(cases)}]")
    shell, app = (str(Path(arg).resolve(strict=True)) for arg in sys.argv[1:3])
    for case in sys.argv[3:] or cases:
        subprocess.run([
            "bwrap", "--die-with-parent", "--ro-bind", "/", "/", "--unshare-net",
            "--tmpfs", "/tmp", "--dir", str(PROFILE),
            "--size", str(PROFILE_BYTES), "--tmpfs", str(PROFILE),
            "--setenv", "HOME", "/tmp", "--setenv", "XDG_RUNTIME_DIR", "/tmp",
            "--unsetenv", "DBUS_SESSION_BUS_ADDRESS", "--unsetenv", "WAYLAND_DISPLAY",
            "--unsetenv", "DISPLAY", "--setenv", "MOZ_HEADLESS", "1",
            "--proc", "/proc", "--dev", "/dev", "--",
            sys.executable, "-B", str(Path(__file__).resolve()), "--isolated", shell, app, case,
        ], check=True, timeout=40)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        log = Path("/tmp/cookie-error.log")
        if log.is_file():
            print("\n".join(log.read_text(errors="replace").splitlines()[-28:]), file=sys.stderr)
        raise
