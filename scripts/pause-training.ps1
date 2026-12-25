# Pauses or resumes a Map AI training (and any other Map AI job on the graphics card), for
# example to have a quiet night next to the computer.
#
#   powershell -ExecutionPolicy Bypass -File scripts\pause-training.ps1           pause
#   powershell -ExecutionPolicy Bypass -File scripts\pause-training.ps1 -Resume   go on
#
# A paused job is frozen where it is: it keeps its memory, the card goes idle within seconds, and it
# goes on at the very step it stopped at. Nothing is lost and no training time is used up: the
# trainers count only the time they work (scripts/ai/mapgen/clock.py), and the time limits of the
# driver only count while it is awake (wakefulTimeout in scripts/ai/pipeline.ts). The program that
# runs the stages one after another is frozen as well, so it cannot start the next stage during a
# pause. data\generator\training-paused.json marks a pause that is on: the administration panel shows it
# and does not offer to cancel a frozen training. data\logs\training-pauses.jsonl keeps what was paused
# and for how long.
param([switch]$Resume)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$marker = Join-Path $root 'data\generator\training-paused.json'
$history = Join-Path $root 'data\logs\training-pauses.jsonl'
foreach ($file in $marker, $history) { New-Item -ItemType Directory -Force (Split-Path -Parent $file) | Out-Null }

Add-Type -Namespace MapAiPause -Name Native -MemberDefinition @'
[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(System.IntPtr handle);
[DllImport("ntdll.dll")] public static extern int NtResumeProcess(System.IntPtr handle);
'@

# The programs that run the stages of a training first (they must not start a next stage), then
# the Python processes that run a Map AI script and the helper processes those started.
function Get-Jobs {
  $drivers = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -match 'train-mapgen\.ts' })
  $all = @(Get-CimInstance Win32_Process -Filter "Name = 'python.exe'")
  $found = @{}
  $queue = New-Object System.Collections.Queue
  foreach ($p in $all) {
    if ($p.CommandLine -and $p.CommandLine -match '[\\/]scripts[\\/]ai[\\/]mapgen[\\/]') { $queue.Enqueue($p) }
  }
  while ($queue.Count) {
    $p = $queue.Dequeue()
    if ($found.ContainsKey([int]$p.ProcessId)) { continue }
    $found[[int]$p.ProcessId] = $p
    foreach ($c in $all) {
      if ($c.ParentProcessId -eq $p.ProcessId -and $c.CreationDate -ge $p.CreationDate) { $queue.Enqueue($c) }
    }
  }
  @($drivers) + @($found.Values)
}

function Get-JobRecord($p) {
  $name = $p.Name
  if ($p.CommandLine -and $p.CommandLine -match '([A-Za-z_-]+\.(py|m?ts))') { $name = $Matches[1] }
  [pscustomobject]@{ pid = [int]$p.ProcessId; started = $p.CreationDate.ToFileTimeUtc(); name = $name }
}

function Set-Frozen([int]$id, [bool]$frozen) {
  $process = [System.Diagnostics.Process]::GetProcessById($id)
  try {
    if ($frozen) { [MapAiPause.Native]::NtSuspendProcess($process.Handle) }
    else { [MapAiPause.Native]::NtResumeProcess($process.Handle) }
  } finally { $process.Dispose() }
}

function Save-Marker($at, $text, $jobs) {
  $json = [pscustomobject]@{ pausedAt = $at; pausedAtText = $text; jobs = @($jobs) } | ConvertTo-Json -Depth 4
  Set-Content -Path $marker -Value $json -Encoding ASCII
}

if (-not $Resume) {
  if (Test-Path $marker) {
    $state = Get-Content $marker -Raw | ConvertFrom-Json
    $at = [long]$state.pausedAt; $text = [string]$state.pausedAtText; $jobs = @($state.jobs)
    $before = $true
  } else {
    $at = (Get-Date).ToFileTimeUtc(); $text = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'); $jobs = @()
    $before = $false
  }
  # The marker goes first, and again after every process: what is frozen stays on record when this script is stopped.
  Save-Marker $at $text $jobs
  $new = @()
  foreach ($pass in 1, 2) {
    foreach ($p in (Get-Jobs)) {
      $record = Get-JobRecord $p
      if ($jobs | Where-Object { $_.pid -eq $record.pid -and [long]$_.started -eq $record.started }) { continue }
      $code = Set-Frozen $record.pid $true
      if ($code -ne 0) { Write-Host ("Process {0} could not be paused (code {1})." -f $record.pid, $code); continue }
      $jobs += $record; $new += $record.name
      Save-Marker $at $text $jobs
    }
    # A stage may have ended this very second and started the next one.
    if ($pass -eq 1) { Start-Sleep -Seconds 4 }
  }
  if ($new.Count) {
    Write-Host ("PAUSED: {0}. The graphics card goes quiet within seconds. Nothing is lost." -f ($new -join ', '))
  } elseif ($before -and $jobs.Count) {
    Write-Host ("Paused already since {0}." -f $text)
  } else {
    Write-Host 'Nothing is working on the graphics card right now.'
    Remove-Item -Path $marker -Force
    exit 0
  }
  Write-Host 'To go on: the same command with -Resume.'
  exit 0
}

if (-not (Test-Path $marker)) { Write-Host 'Nothing is paused.'; exit 0 }
$state = Get-Content $marker -Raw | ConvertFrom-Json
$alive = @{}
foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name = 'python.exe' OR Name = 'node.exe'")) { $alive[[int]$p.ProcessId] = $p.CreationDate.ToFileTimeUtc() }
$resumed = @(); $gone = @(); $stuck = @()
$jobs = @($state.jobs)
# In the reverse order of freezing: the trainers first, the program that runs the stages last.
[array]::Reverse($jobs)
foreach ($job in $jobs) {
  if ($alive.ContainsKey([int]$job.pid) -and $alive[[int]$job.pid] -eq [long]$job.started) {
    $code = Set-Frozen ([int]$job.pid) $false
    if ($code -eq 0) { $resumed += [string]$job.name }
    else { $stuck += $job; Write-Host ("Process {0} could not be resumed (code {1})." -f $job.pid, $code) }
  } else { $gone += [string]$job.name }
}
$seconds = [int]([DateTime]::UtcNow - [DateTime]::FromFileTimeUtc([long]$state.pausedAt)).TotalSeconds
$line = [pscustomobject]@{ pausedAt = [string]$state.pausedAtText; resumedAt = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  seconds = $seconds; resumed = @($resumed); gone = @($gone) } | ConvertTo-Json -Depth 4 -Compress
Add-Content -Path $history -Value $line -Encoding ASCII
if ($stuck.Count) {
  # What could not be let go stays on record, so that the same command can try again.
  Save-Marker ([long]$state.pausedAt) ([string]$state.pausedAtText) $stuck
  Write-Host 'Some processes are still paused. Run the same command again.'
} else {
  Remove-Item -Path $marker -Force
}
$minutes = [Math]::Round($seconds / 60)
if ($resumed.Count) { Write-Host ("RESUMED after {0} min: {1}." -f $minutes, ($resumed -join ', ')) }
if ($gone.Count) {
  Write-Host ("These ended while they were paused: {0}." -f ($gone -join ', '))
  Write-Host 'Settings, AI training offers to go on with the training from what it had saved.'
}
if (-not $resumed.Count -and -not $gone.Count) { Write-Host 'Nothing was paused any more.' }
