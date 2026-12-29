# herdr-file-transfer-sftp-windows

Night Desk layout and Files for Herdr Desktop. Remote transfers use OpenSSH scp (SFTP by default with modern OpenSSH).

Windows adaptation of [Files Transfer by vladimiryakimenko](https://github.com/vladimiryakimenko/herdr-files-transfer), based on File Icons and Herdr's built-in Files panel. Modified 2026-11-17; see NOTICE. Not an official Herdr release.

## Install Night Desk and Files on Windows

1. Install Herdr Desktop 0.1.18 or later and open it once under your usual Windows account.
2. [Download the ZIP](https://github.com/puppyjih/herdr-file-transfer-sftp-windows/archive/refs/heads/main.zip) and extract **the entire folder**.
3. Double-click **`install.cmd`**. If the layout does not switch automatically, choose **Settings → Look → night-desk**.

The CMD installer uses Windows Robocopy. It needs no administrator privileges or PowerShell script execution. It installs or updates all 12 modules under %USERPROFILE%\.config\herdr-app (or HERDR_APP_HOME), backs up existing modules under data/night-desk-installer, and keeps existing Night Desk layout and theme files, key bindings and shell profiles. To update, run the same installer from a freshly extracted ZIP.

~~~bat
install.cmd --no-activate
install.cmd --files-only
~~~

These are optional alternatives. The first installs without switching layouts. The second updates only an existing Files module. For runtime requirements, backup paths and opt-in session recovery, see the [Night Desk guide in Korean](NIGHT-DESK.md).

## Install Night Desk and Files on macOS or Linux

Open Herdr Desktop once, make sure `herdr-app` is on PATH and run the following from the extracted folder.

~~~sh
sh install-night-desk.sh
~~~

Use `--no-activate` to keep your current layout. The installer checks all 12 modules, backs up existing modules in `$HERDR_APP_HOME/data/night-desk-installer` and preserves existing layout and theme files. The default home is `~/.config/herdr-app`. The older `sh install.sh` installs Files alone.

Windows PowerShell session recovery is Windows-only. On Linux, local trash uses `gio trash`. On macOS it uses `trash`. ZIP operations on either system require Python 3.8+. The Ubuntu installer test used a simulated Herdr CLI. Native macOS and Linux desktop sessions have not been verified for this update.

## What it adds

- Open **탐색기** in a new tab pinned to the current folder and machine. Use the breadcrumbs, history, per-machine favorites, details or large icons. The local folder button opens the system file manager.
- Select once and double-click to enter a folder. Single-click navigation can be restored in Settings. Click a path segment to navigate, or click the last segment to edit the path.
- Upload from the system picker, clipboard or drag and drop. ZIP files stay compressed. Select a ZIP or open its preview to extract it explicitly.
- ZIP runs on the selected host using Windows PowerShell / .NET or Python 3.8+ on Linux and macOS. Extraction creates a new folder and leaves existing files intact. Limits are 16 GiB uncompressed and 50,000 entries, with 200 entries in the preview. No encrypted ZIP, symbolic links, or special files.
- Lists show up to 5,000 items, 160 per page. On Linux, pasting external files uses wl-paste or xclip. The local file manager uses xdg-open.
- Paste an absolute path into the address bar and press Enter. Use the filter below it for partial names or patterns like **\*.png**.
- Name, size, and modification-date headers toggle ascending/descending sorting; folders stay first. The sort preference persists.
- Ctrl-click to pick items or Shift-click to select a range. Use the download button or right-click the selection.
- Right-click files for Cut, Copy and Move to. Paste into a folder by right-clicking it, or into the current directory by right-clicking a file or empty space. Ctrl+X, Ctrl+C and Ctrl+V work in the Files panel.
- Drag files onto a folder to move them on the same machine. Drag between local and remote folders in Split to copy.
- The **`>_` icon** next to download Settings opens a new terminal in the browsed folder on the same machine.
- **분할** shows a local folder on the left and the Files folder on the right. Select items and use **Upload →** or **← Download**.
- Downloads prompt for a local destination once per selection. Switch **설정 → 내려받을 위치 → 지정 폴더** to use saved destinations. Explicit Split arrows and drops use the chosen destination directly. Downloads stamp received copies with the local receipt time.
- Modification dates from Windows and remote POSIX hosts are displayed in the local computer's timezone. Unknown dates sort last.
- Terminal folder tracking defaults to ON. Entering a folder, going Up or Back turns it OFF and pins both the folder and its machine, even when another terminal is selected. Click the terminal link button to resume following or pin the current location. Browsing never changes the terminal directory.
- In a local Herdr terminal, `ssh user@host` and `ssh alias` also follow the connected POSIX server. Files starts at the remote home and follows prompts such as `user@host:~/project$` after `cd`. With a custom prompt that omits the path, Files keeps the last folder it could identify. `exit` returns the panel to the local shell while tracking is on.
- Copy files/folders in Explorer, then Ctrl+V or Paste into this folder in Files.
- Drag files/folders onto a row to upload/copy into that folder.
- New file, new folder, rename, copy path, Show in Explorer, local Recycle Bin.
- Transfers are grouped by selection with file-level status, saved names and retries. Name conflicts prompt to keep both, skip or replace a regular file. An optional checkbox applies a choice to the remaining compatible conflicts in that batch.
- Click once to select a file. Space toggles read-only image, ZIP, text or Markdown previews in Files, including Split. Enter and double-click also open files. Esc, Back or Up closes the preview first.
- Local file operations use platform-specific tools. Herdr machines can expose remote Linux, macOS or Windows paths.

## Optional Files-only installation for Pixel HQ

Windows file operations use Windows PowerShell 5.1 at runtime. Remote transfers also require Windows OpenSSH. The following PowerShell installer is for users who want to keep the Pixel HQ layout.
Start Herdr with Pixel HQ selected, open PowerShell in this repository, and run:

```powershell
.\install-windows.ps1
```

The installer creates `mods/files-transfer-windows` and clones the current layout to
`pixel-hq-files-transfer-windows`. It connects only the clone's Files block; the Files
button remains the same. Existing names are refused, not overwritten.
Return to the old layout in Settings → Look. No EXE build is needed.

## Remote connections

Files supports machines connected through Herdr (with herdr-core) and plain SSH sessions
opened in a local terminal. Plain SSH following requires a known host key and non-interactive
OpenSSH key/agent authentication. Put connection options such as a custom port or identity
in an OpenSSH config alias for this mode. Transfers use the corresponding SSH target
and Windows `scp.exe` with BatchMode=yes. A host that only offers SFTP, without a shell
or Herdr connection, cannot be added as a standalone SFTP session by this mod.

Remote POSIX steps use `sh`/`mktemp` and the original placement script. Remote Windows
filesystem actions use a small PowerShell helper sent in memory; no separate server
software or permanent helper file is installed. Drive/UNC paths select Windows handling.
Use a normal `~/.ssh/config` Host alias for custom ports, keys and IPv6 hosts.

## Implementation and limits

PowerShell helpers use JSON requests (passed through UTF-16LE EncodedCommand), literal
paths and .NET operations. No shell interpolation of file names, no execution-policy
change. A new temporary folder holds transfers until publication. Only an explicit file replacement may overwrite an existing file. A change to the target metadata after confirmation stops replacement. Directories are never merged or overwritten. Source links/junctions are refused for local recursive copy.
Failed jobs report errors; multiple selected items are not an all-or-nothing transaction:
items already published before a later failure remain at the destination.

The transfer panel processes items sequentially. It keeps active and recent batches in the open Files view, with per-item completion, errors, retries and measured byte counts when available. Before starting a batch it checks the destination for name conflicts. Pending items can be cancelled, and Windows workers support in-flight cancellation before publication. Retrying checks the destination again. Keep the view open until your transfers finish. Remote permanent deletion still requires the original confirmation dialog. Local deletion
uses the Windows Recycle Bin; cancelling Windows' operation must leave the file in place.
HEIC/AVIF need a codec and are not promised by this port; common PNG/JPEG/GIF/BMP/SVG and
Windows-supported TIFF/ICO are the intended preview formats. macOS paths remain in the
source but are not regression-tested in this adaptation.

## Validation

```powershell
python -X utf8 tests/windows_smoke.py
& "$env:LOCALAPPDATA\Programs\herdr-app\herdr-app.exe" check "$PWD\mods\files-transfer-windows"
```

The smoke check uses disposable local files to exercise Windows filesystem operations,
detached transfers, Unicode/quotes/brackets, duplicate names, hidden folder contents and
Windows destination finalization. It never connects to a user's server unless explicitly invoked with `--remote-machine <alias>`.
A Windows-to-Linux SCP roundtrip has passed on a configured test host. Windows-to-Windows overwrite was separately tested with a disposable file transferred over SCP and finalized by Herdr on a remote Windows PC. If the SCP account owns the staged file and Windows denies replacement, Herdr retries once with its own temporary copy after rechecking the destination.

## Publishing / credits

You may publish a modified version subject to Apache-2.0 and the retained third-party
licenses: keep LICENSE, NOTICE, source attributions, Material Icon Theme's MIT notice,
and Lucide's ISC notice. Mark modified files. A new independent GitHub repository is allowed; a GitHub Fork is not required.
Retain the upstream attribution and all required license notices. Do not include your `.ssh` files, app state, personal logs or machine
addresses in a public repository. The installer never creates or pushes a GitHub repository.
See LICENSE, NOTICE, and the LICENSE-* files inside the mod. Original documentation is
in UPSTREAM_README.md; its macOS installation command is not the Windows installer.
