# powershell -File scripts\ui-test\procs.ps1 [-Kill]
# Lists the sandbox's processes (command line holds its root, "-p <port>" or the mock port; or a descendant of the server/mock PID) and the commit charge.
param([switch]$Kill)
$root = if ($env:LH_SANDBOX_ROOT) { $env:LH_SANDBOX_ROOT } else { Join-Path $env:TEMP 'lh-sandbox' }
$st = $null
$sf = Join-Path $root 'state.json'
if (Test-Path $sf) { $st = Get-Content $sf -Raw | ConvertFrom-Json }
$all = Get-CimInstance Win32_Process
$mine = @{}
function Add-Tree($id) {
	if ($mine.ContainsKey($id)) { return }
	$mine[$id] = $true
	foreach ($c in ($all | Where-Object { $_.ParentProcessId -eq $id })) { Add-Tree $c.ProcessId }
}
$root = [System.IO.Path]::GetFullPath($root)
$needles = @($root)
if ($st) { $needles += $st.root; $needles += $st.dataDir; $needles += "-p $($st.port)"; $needles += "--port $($st.port)"; $needles += "$($st.mockPort)" }
$needles = @($needles | Where-Object { $_ } | ForEach-Object { [string]$_ })
foreach ($p in $all) {
	if ($p.ProcessId -eq $PID) { continue }
	$cl = [string]$p.CommandLine
	if (-not $cl -or $cl -like '*procs.ps1*') { continue }
	foreach ($n in $needles) {
		# Case-insensitive, and a port needle must end at a word edge ("-p 3004" at the end of a command line has no trailing space).
		$isPath = $n.Contains('') -or $n.Contains('/')
		$hit = if ($isPath) { $cl.IndexOf($n, [StringComparison]::OrdinalIgnoreCase) -ge 0 } else { $cl -match ('(^|\s)' + [regex]::Escape($n) + '(\s|$)') }
		if ($n.Trim() -and $hit -and ($isPath -or $cl -like '*sandbox.mjs*' -or $cl -like '*next*')) { Add-Tree $p.ProcessId; break }
	}
}
# Whatever listens on the sandbox ports is the sandbox, even when the launcher that started it is gone.
if ($st) { foreach ($port in @($st.port, $st.mockPort)) { foreach ($c in @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) { Add-Tree ([int]$c.OwningProcess) } } }
if ($st) { foreach ($k in @('serverPid', 'mockPid')) { $v = $st.$k; if ($v -and ($all | Where-Object ProcessId -eq $v)) { Add-Tree ([int]$v) } } }
$mine.Remove([int]$PID) | Out-Null
$rows = @($all | Where-Object { $mine.ContainsKey($_.ProcessId) } | ForEach-Object { [pscustomobject]@{ PID = $_.ProcessId; Name = $_.Name; MB = [math]::Round($_.WorkingSetSize / 1MB) } })
if ($rows.Count) { $rows | Format-Table -AutoSize | Out-String | Write-Output } else { Write-Output 'no sandbox processes' }
$os = Get-CimInstance Win32_OperatingSystem
$charge = [math]::Round(100 * ($os.TotalVirtualMemorySize - $os.FreeVirtualMemory) / $os.TotalVirtualMemorySize, 1)
Write-Output "commit charge $charge %"
if ($Kill -and $rows.Count) { foreach ($r in $rows) { & taskkill /PID $r.PID /T /F 2>$null | Out-Null }; Write-Output 'killed' }
