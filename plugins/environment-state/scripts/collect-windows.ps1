# Reads the battery and the network names on Windows and writes them to stdout as UTF-8 JSON.
# Called from collect.js. Kept ASCII-only so that Windows PowerShell 5.1 reads it without a BOM.
param(
  [switch]$Battery,
  [switch]$Network
)
$ErrorActionPreference = 'Stop'
# netsh writes with the console code page, and PowerShell decodes it with this encoding.
# Switching to UTF-8 first keeps SSIDs with characters such as U+2019 intact, and the JSON below is UTF-8 too.
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$result = [ordered]@{}

if ($Battery) {
  try {
    $device = Get-CimInstance -ClassName Win32_Battery | Select-Object -First 1
    if ($null -eq $device) {
      $result.battery = [ordered]@{ present = $false }
    } else {
      # BatteryStatus 2 means the power cable is connected, 1 means running on the battery.
      $result.battery = [ordered]@{
        present = $true
        status = [int]$device.BatteryStatus
        percent = [int]$device.EstimatedChargeRemaining
      }
    }
  } catch {
    $result.battery = [ordered]@{ error = $_.Exception.Message }
  }
}

if ($Network) {
  try {
    $names = @()
    $ssid = netsh wlan show interfaces | Select-String '^\s*SSID\s*:\s*(.+)$' | Select-Object -First 1
    if ($null -ne $ssid) { $names += $ssid.Matches[0].Groups[1].Value.Trim() }
    $names += @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
    $result.network = [ordered]@{ names = @($names | Select-Object -Unique) }
  } catch {
    $result.network = [ordered]@{ error = $_.Exception.Message }
  }
}

$result | ConvertTo-Json -Depth 4 -Compress
