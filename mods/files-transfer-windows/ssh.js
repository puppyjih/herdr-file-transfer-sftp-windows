// SSH terminal location following. Apache-2.0; see LICENSE and NOTICE.
import { exec as herdrExec, readTextFile as herdrRead } from "herdr";

const PREFIX = "ssh:";
const DESTINATION = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const SSH_OPTIONS = ["-n", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
  "-o", "UpdateHostKeys=no", "-o", "ConnectTimeout=5", "-o", "ClearAllForwardings=yes", "-o", "RemoteCommand=none"];

export function sshProcess(terminal) {
  const { argv, pid } = terminal?.foreground ?? {};
  if (argv?.length !== 2 || !pid || !/(?:^|[\\/])ssh(?:\.exe)?$/i.test(argv[0]) || !DESTINATION.test(argv[1])) return null;
  return { pid, on: PREFIX + argv[1] };
}

export const directSsh = on => typeof on === "string" && on.startsWith(PREFIX);
export const machineLabel = on => directSsh(on) ? on.slice(PREFIX.length) : on;

// Only read the current prompt. History and terminal output never pick the SSH host.
export function promptPath(text, serverHome, on) {
  const line = typeof text === "string" ? text.trimEnd().split(/\r?\n/).pop() : "";
  const prompt = line?.match(/^(?:\([^\r\n()]*\)\s+)?([^\s@]+)@[\w.-]+:(~(?:\/[^\x00-\x1f]*)?|\/[^\x00-\x1f]*)\s*[#$]\s*$/);
  const login = machineLabel(on).split("@");
  if (!prompt || (login.length > 1 && prompt[1] !== login[0])) return null;
  const path = prompt[2].trimEnd();
  if (path.startsWith("/")) return path;
  return serverHome ? serverHome.replace(/\/$/, "") + path.slice(1) || "/" : null;
}

const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";

export function exec(command, args = [], options = {}) {
  if (!directSsh(options.on)) return herdrExec(command, args, options);
  const target = machineLabel(options.on);
  if (!DESTINATION.test(target)) throw new Error("Invalid SSH target");
  const prefix = options.cwd ? "cd " + quote(options.cwd) + " && " : "";
  return herdrExec("ssh", [...SSH_OPTIONS, target, prefix + "exec " + [command, ...args].map(quote).join(" ")],
    { timeout: options.timeout ?? 12000 });
}

export async function readTextFile(path, options) {
  if (!directSsh(options?.on)) return herdrRead(path, options);
  const result = await exec("head", ["-c", "1048576", path], options);
  return result.code === 0 ? result.stdout : null;
}
