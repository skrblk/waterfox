#!/usr/bin/env python3
"""Run the cookie service on a small, isolated tmpfs to provoke SQLITE_FULL."""

import os
from pathlib import Path
import re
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
Services.obs.addObserver(() => signal("closed"), "cookie-db-closed");
signal("ready");
waitFor("fill");
for (let i = 0; i < 120; ++i) {
  add("large-" + i, "x".repeat(3000));
}
waitFor("finish");
add("memory-only", "after the full write");
if (!Services.cookies.cookies.some(cookie => cookie.name == "memory-only")) {
  throw new Error("Cookie updates stopped working in memory");
}
Services.obs.notifyObservers(null, "profile-before-change");
"""

VERIFY = """
const names = Services.cookies.cookies.map(cookie => cookie.name);
if (!names.includes("before")) {
  throw new Error("The previously saved cookie did not survive reopening");
}
if (names.includes("memory-only")) {
  throw new Error("Cookie persistence resumed before reopening");
}
addAndWait("after");
Services.obs.notifyObservers(null, "profile-before-change");
"""


def wait_for(predicate, process, message):
    end = time.monotonic() + 12
    while not predicate() and process.poll() is None and time.monotonic() < end:
        time.sleep(0.025)
    if not predicate():
        raise RuntimeError(message)


def run_test(shell, app):
    fs = os.statvfs(PROFILE)
    if fs.f_blocks * fs.f_frsize != PROFILE_BYTES or any(PROFILE.iterdir()):
        raise RuntimeError("Expected a fresh, size-limited test filesystem")
    process_args = [shell, "-g", app, "-a", str(Path(app) / "browser"), "-e"]
    env = dict(os.environ, LD_LIBRARY_PATH=app, MOZ_LOG="cookie:3")
    error = Path("/tmp/cookie-error.log")
    with error.open("w") as log:
        with subprocess.Popen(process_args + [SETUP + EXERCISE], env=env, stderr=log) as proc:
            try:
                wait_for(Path("/tmp/ready").exists, proc, "Could not save the seed cookie")
                inode = DATABASE.stat().st_ino
                room = os.statvfs(PROFILE)
                with FILLER.open("wb") as filler:
                    os.posix_fallocate(filler.fileno(), 0, room.f_bavail * room.f_frsize)
                if os.statvfs(PROFILE).f_bavail:
                    raise RuntimeError("The test filesystem still has free blocks")
                Path("/tmp/fill").touch()

                def write_error_logged():
                    return bool(re.search(r"Error 13\b|Transaction failed to commit", error.read_text(errors="replace")))

                wait_for(write_error_logged, proc, "No cookie write error on the full filesystem")
                wait_for(Path("/tmp/closed").exists, proc, "Cookie connection did not close")
                if not DATABASE.exists() or DATABASE.stat().st_ino != inode:
                    raise AssertionError("SQLITE_FULL moved or replaced the cookie database")
                if Path(str(DATABASE) + ".bak").exists():
                    raise AssertionError("SQLITE_FULL started a cookie database rebuild")
                if not re.search(r"Error 13\b", error.read_text(errors="replace")):
                    raise AssertionError("The storage callback hid the SQLite disk-full code")
            finally:
                FILLER.unlink(missing_ok=True)
                Path("/tmp/finish").touch()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
            if proc.returncode:
                raise RuntimeError(f"Cookie test process exited with {proc.returncode}")

    subprocess.run(process_args + [SETUP + VERIFY], env=env, check=True, timeout=15)
    print("SQLITE_FULL preserved the original database and the seed cookie; writes work after reopening")


def main():
    if len(sys.argv) == 4 and sys.argv[1] == "--isolated":
        run_test(*sys.argv[2:])
        return
    if len(sys.argv) != 3:
        raise SystemExit(f"Usage: {sys.argv[0]} XPCSHELL WATERFOX_PACKAGE_DIRECTORY")
    shell, app = (str(Path(arg).resolve(strict=True)) for arg in sys.argv[1:])
    os.execvp(
        "bwrap",
        [
            "bwrap", "--die-with-parent", "--ro-bind", "/", "/", "--unshare-net",
            "--tmpfs", "/tmp", "--dir", str(PROFILE),
            "--size", str(PROFILE_BYTES), "--tmpfs", str(PROFILE),
            "--setenv", "HOME", "/tmp", "--setenv", "XDG_RUNTIME_DIR", "/tmp",
            "--unsetenv", "DBUS_SESSION_BUS_ADDRESS", "--unsetenv", "WAYLAND_DISPLAY",
            "--unsetenv", "DISPLAY", "--setenv", "MOZ_HEADLESS", "1",
            "--proc", "/proc", "--dev", "/dev", "--",
            sys.executable, "-B", str(Path(__file__).resolve()), "--isolated", shell, app,
        ],
    )


if __name__ == "__main__":
    try:
        main()
    except Exception:
        log = Path("/tmp/cookie-error.log")
        if log.is_file():
            print("\n".join(log.read_text(errors="replace").splitlines()[-28:]), file=sys.stderr)
        raise
