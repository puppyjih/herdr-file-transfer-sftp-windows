import { exec, hc } from "herdr";

// Measure over an interval rather than displaying the load since boot.
const WINDOWS = [
  "$ErrorActionPreference='Stop'",
  "$os=Get-CimInstance Win32_OperatingSystem",
  "$drive=Get-CimInstance Win32_LogicalDisk -Filter (\"DeviceID='\"+$env:SystemDrive+\"'\")",
  "$cpu=Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter \"Name='_Total'\"",
  "if ($null -eq $cpu.PercentProcessorTime) {throw 'CPU counter unavailable'}",
  "@{system='Windows';cpu=[double]$cpu.PercentProcessorTime;ram=[double]($os.TotalVisibleMemorySize-$os.FreePhysicalMemory)*1024;ramTotal=[double]$os.TotalVisibleMemorySize*1024;disk=[double]($drive.Size-$drive.FreeSpace);diskTotal=[double]$drive.Size;volume=$env:SystemDrive} | ConvertTo-Json -Compress"
].join("\n");

const UNIX = `set -eu
export LC_ALL=C
system=$(uname -s)
if [ "$system" = Darwin ]; then
  total=$(sysctl -n hw.memsize)
  used=$(vm_stat | awk 'NR==1 {size=$8} /Pages (active|wired down)|Pages occupied by compressor/ {sum+=$NF} END {printf "%.0f",sum*size}')
  cpu=$(top -l 2 -n 0 -s 1 | awk '/CPU usage/ {busy=100-$(NF-1)} END {print busy}')
  system=macOS
  volume=/System/Volumes/Data
  [ -d "$volume" ] || volume=/
else
  sample() { awk '/^cpu / {print $2+$3+$4+$5+$6+$7+$8+$9,$5+$6;exit}' /proc/stat; }
  set -- $(sample)
  start=$1 idle=$2
  sleep 1
  set -- $(sample)
  cpu=$(awk -v a="$start" -v b="$1" -v c="$idle" -v d="$2" 'BEGIN {if(b>a) print 100*(1-(d-c)/(b-a));else print 0}')
  set -- $(awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END {printf "%.0f %.0f",t*1024,(t-a)*1024}' /proc/meminfo)
  total=$1 used=$2 volume=/
fi
set -- $(df -Pk "$volume" | awk 'END {printf "%.0f %.0f",$2*1024,$3*1024}')
printf '{"system":"%s","cpu":%s,"ram":%s,"ramTotal":%s,"disk":%s,"diskTotal":%s,"volume":"%s"}' "$system" "$cpu" "$used" "$total" "$2" "$1" "$volume"`;

export async function connections() {
  const result = await hc(["machine", "ls", "--json"]);
  if (result.code !== 0) throw new Error("장비 목록을 읽지 못했습니다.");
  return [{ name: null, state: "connected" }, ...(JSON.parse(result.stdout).machines ?? [])];
}

export async function readMetrics(on, platform) {
  const options = { on, timeout: 18000 };
  if (!platform) {
    const os = await exec("uname", ["-s"], options).catch(() => null);
    platform = os?.code === 0 && /^(Linux|Darwin)$/.test(os.stdout.trim()) ? "unix" : "windows";
  }
  const result = platform === "windows"
    ? await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS], options)
    : await exec("sh", ["-c", UNIX], options);
  if (result.code !== 0) throw new Error("사용량 조회 실패");
  const data = JSON.parse(result.stdout.trim());
  if (![data.cpu, data.ram, data.ramTotal, data.disk, data.diskTotal].every(Number.isFinite) ||
    data.ramTotal <= 0 || data.diskTotal <= 0) throw new Error("사용량 데이터가 부족합니다.");
  return { ...data, platform };
}
