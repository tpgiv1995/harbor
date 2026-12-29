# One line a second: <unix ms> <3D engine use of one process, percent>. Ends when it is stopped.
param([Parameter(Mandatory)][int]$ProcessId, [Parameter(Mandatory)][string]$Out)
Get-Counter -Counter "\GPU Engine(pid_${ProcessId}_*engtype_3D)\Utilization Percentage" -SampleInterval 1 -Continuous -ErrorAction SilentlyContinue | ForEach-Object {
  $sum = ($_.CounterSamples | Measure-Object CookedValue -Sum).Sum
  $ms = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  [System.IO.File]::AppendAllText($Out, "$ms $([math]::Round($sum, 3))`n")
}
