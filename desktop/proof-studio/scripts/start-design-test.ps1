$ErrorActionPreference = 'Stop'
$studio = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
function Ready {
  try {
    $data = Invoke-RestMethod 'http://127.0.0.1:5298/__proof/website' -Method Post -Headers @{Origin='null'} -Body '{"action":"ready"}' -TimeoutSec 2
    return $data.designTest -eq $true -and $data.adminLogin -eq $true
  } catch { return $false }
}
if (!(Ready)) {
  if (Get-NetTCPConnection -State Listen -LocalPort 5298 -ErrorAction SilentlyContinue) { throw 'Port 5298 is already occupied' }
  $node = (Get-Command node.exe).Source
  $service = Start-Process -FilePath $node -ArgumentList 'scripts/start-design-test.mjs' -WorkingDirectory $studio -WindowStyle Hidden -PassThru
  Start-Sleep -Seconds 2
  if ($service.HasExited -or !(Ready)) { throw 'Design test service not ready' }
}
Write-Output 'Design test studio ready: http://127.0.0.1:5298/?panel=proof'
