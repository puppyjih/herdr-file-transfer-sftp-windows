"""Read the signed-in Codex account's quota through its stdio App Server."""

import json
import math
import os
import platform
from pathlib import Path
import queue
import shutil
import subprocess
import threading
import time


class UsageError(Exception):
    pass


def find_codex():
    if os.name != "nt":
        return shutil.which("codex")
    installed = shutil.which("codex.exe")
    if installed:
        return installed
    if os.environ.get("LOCALAPPDATA"):
        desktop = Path(os.environ["LOCALAPPDATA"]) / "Programs/OpenAI/Codex/bin/codex.exe"
        if desktop.is_file():
            return str(desktop)

    # The regular npm installation on Windows exposes a shim on PATH.
    # Locate its native exe so it can run with redirected stdio and no window.
    prefixes = [os.environ.get("APPDATA")]
    shim = shutil.which("codex.cmd")
    roots = [Path(shim).parent] if shim else []
    roots.extend(Path(prefix) / "npm" for prefix in prefixes if prefix)
    arm = platform.machine().lower() in ("arm64", "aarch64")
    architectures = ("arm64", "x64") if arm else ("x64",)
    for root in dict.fromkeys(roots):
        npm = root / "node_modules" / "@openai" / "codex"
        for arch in architectures:
            triple = ("aarch64" if arch == "arm64" else "x86_64") + "-pc-windows-msvc"
            locations = (
                npm / "node_modules" / "@openai" / ("codex-win32-" + arch) / "vendor",
                npm / "vendor",
            )
            for vendor in locations:
                exe = vendor / triple / "bin" / "codex.exe"
                if exe.is_file():
                    return str(exe)
    return None


def read_reply(messages, request_id, deadline):
    while time.monotonic() < deadline:
        try:
            message = messages.get(timeout=max(0, deadline - time.monotonic()))
        except queue.Empty:
            break
        if message is None:
            raise UsageError("server_ended")
        if message.get("id") == request_id:
            return message
    raise UsageError("timeout")


def read_limits(exe):
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    worker = subprocess.Popen(
        [exe, "app-server", "--listen", "stdio://"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        text=True, encoding="utf-8", errors="replace", creationflags=flags,
    )
    messages = queue.Queue()

    def read_stdout():
        try:
            for line in worker.stdout:
                try:
                    message = json.loads(line)
                    if isinstance(message, dict):
                        messages.put(message)
                except ValueError:
                    continue
        finally:
            messages.put(None)

    def send(message):
        worker.stdin.write(json.dumps(message) + "\n")
        worker.stdin.flush()

    threading.Thread(target=read_stdout, daemon=True).start()
    deadline = time.monotonic() + 12
    try:
        send({"id": 1, "method": "initialize", "params": {
            "clientInfo": {"name": "herdr_pixel_activity", "version": "0.1.0"}
        }})
        if "error" in read_reply(messages, 1, deadline):
            raise UsageError("initialize_failed")
        send({"method": "initialized"})
        send({"id": 2, "method": "account/rateLimits/read"})
        reply = read_reply(messages, 2, deadline)
        if "error" in reply:
            if reply["error"].get("code") == -32601:
                raise UsageError("api_unavailable")
            # Query mode only. Do not start a login or print account details.
            send({"id": 3, "method": "account/read", "params": {"refreshToken": False}})
            account = (read_reply(messages, 3, deadline).get("result") or {}).get("account")
            if not account or account.get("type") == "apiKey":
                raise UsageError("chatgpt_login_required")
            raise UsageError("query_failed")
        return reply.get("result") or {}
    finally:
        worker.stdin.close()
        try:
            worker.wait(timeout=2)
        except subprocess.TimeoutExpired:
            worker.kill()
            worker.wait()


def valid_number(value):
    return type(value) in (int, float) and math.isfinite(value)


def summarize(result):
    limits = result.get("rateLimitsByLimitId") or {}
    codex = limits.get("codex") or result.get("rateLimits") or {}
    windows = []
    for key in ("primary", "secondary"):
        window = codex.get(key) or {}
        percent = window.get("usedPercent")
        if not valid_number(percent) or not 0 <= percent <= 100:
            continue
        duration = window.get("windowDurationMins")
        reset = window.get("resetsAt")
        windows.append({
            "kind": key,
            "remaining": round(100 - percent, 1),
            "minutes": duration if valid_number(duration) and duration > 0 else None,
            "reset": reset if valid_number(reset) and reset > 0 else None,
        })
    if not windows:
        raise UsageError("no_windows")
    return {"windows": windows, "updated": int(time.time())}


def main():
    try:
        exe = find_codex()
        if not exe:
            raise UsageError("codex_missing")
        output = summarize(read_limits(exe))
    except UsageError as error:
        output = {"error": str(error)}
    except (OSError, ValueError, TypeError, AttributeError):
        output = {"error": "query_failed"}
    print(json.dumps(output, separators=(",", ":")))


if __name__ == "__main__":
    main()
