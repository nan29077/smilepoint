# 스마일포인트 미리보기 서버 관리 (미리보기.bat · 서버종료.bat에서 호출)
#   -Action status : 포트를 쓰는 프로세스 확인 → 0 비어 있음 / 2 스마일포인트 서버 실행 중 / 3 다른 프로그램이 사용 중
#   -Action stop   : 포트를 쓰는 프로세스를 모두 종료하고, 정말 꺼졌는지 다시 확인 (권한 부족이면 관리자 권한으로 재시도)
param([string]$Action = 'status', [int]$Port = 3070, [switch]$Elevated)
$ErrorActionPreference = 'Continue'

function Get-Listeners {
  $list = @()
  $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if ($conns) {
    $list = @($conns | Select-Object -ExpandProperty OwningProcess -Unique)
  } else {
    # Get-NetTCPConnection을 쓸 수 없는 환경 대비: netstat 결과에서 찾기
    foreach ($line in (netstat -ano | Select-String -Pattern "[:\]]$Port\s+\S+\s+LISTENING\s+(\d+)")) {
      $list += [int]$line.Matches[0].Groups[1].Value
    }
    $list = @($list | Select-Object -Unique)
  }
  return @($list | Where-Object { $_ -gt 0 })
}

function Get-PortOwner([int]$id) {
  $p = Get-Process -Id $id -ErrorAction SilentlyContinue
  $name = if ($p) { $p.ProcessName } else { '알 수 없음' }
  $cmd = ''
  try { $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction Stop).CommandLine } catch {}
  return [pscustomobject]@{ Id = $id; Name = $name; Command = $cmd }
}

function Test-SmilePoint {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 3
    return ($r.Content -match '"mode"\s*:\s*"server"')
  } catch { return $false }
}

function Test-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

$pids = Get-Listeners

if ($Action -eq 'status') {
  if (-not $pids) { exit 0 }
  if (Test-SmilePoint) { exit 2 }
  Write-Host "포트 $Port 를 다른 프로그램이 사용 중입니다:" -ForegroundColor Yellow
  foreach ($id in $pids) { $d = Get-PortOwner $id; Write-Host ("  PID {0} · {1} · {2}" -f $d.Id, $d.Name, $d.Command) }
  exit 3
}

# ---- stop ----
if (-not $pids) { Write-Host "포트 $Port 에서 실행 중인 서버가 없습니다."; exit 0 }
foreach ($id in $pids) {
  $d = Get-PortOwner $id
  Write-Host ("종료: PID {0} · {1}" -f $d.Id, $d.Name)
  if ($d.Command) { Write-Host ("      {0}" -f $d.Command) -ForegroundColor DarkGray }
  if ($id -le 4) { Write-Host '      Windows 시스템 프로세스라 종료할 수 없습니다. 다른 포트를 쓰세요 (.env의 PORT).' -ForegroundColor Yellow; continue }
  # 자식 프로세스까지 함께 종료 (npm → node 처럼 감싼 경우)
  & taskkill.exe /PID $id /T /F *> $null
  if (Get-Process -Id $id -ErrorAction SilentlyContinue) {
    try { Stop-Process -Id $id -Force -ErrorAction Stop } catch { Write-Host ("      종료 실패: {0}" -f $_.Exception.Message) -ForegroundColor Red }
  }
}

# 실제로 포트가 비었는지 최대 5초 확인
for ($i = 0; $i -lt 10; $i++) {
  Start-Sleep -Milliseconds 500
  if (-not (Get-Listeners)) { Write-Host "스마일포인트 미리보기 서버를 종료했습니다. (포트 $Port 비어 있음)" -ForegroundColor Green; exit 0 }
}

$left = Get-Listeners
if (-not (Test-Admin) -and -not $Elevated) {
  Write-Host '권한이 부족해 종료하지 못했습니다. 관리자 권한으로 다시 시도합니다. (사용자 계정 컨트롤 창에서 [예]를 눌러 주세요)' -ForegroundColor Yellow
  try {
    $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Action', 'stop', '-Port', "$Port", '-Elevated')
    if (-not (Get-Listeners)) { Write-Host "스마일포인트 미리보기 서버를 종료했습니다. (포트 $Port 비어 있음)" -ForegroundColor Green; exit 0 }
  } catch { Write-Host '관리자 권한 실행이 취소되었습니다.' -ForegroundColor Red }
}
Write-Host "서버를 끄지 못했습니다. 아직 포트 $Port 를 쓰는 프로세스:" -ForegroundColor Red
foreach ($id in (Get-Listeners)) { $d = Get-PortOwner $id; Write-Host ("  PID {0} · {1} · {2}" -f $d.Id, $d.Name, $d.Command) }
Write-Host '작업 관리자 > 세부 정보에서 위 PID를 직접 끝내거나, PC를 다시 시작해 주세요.'
if ($Elevated) { Start-Sleep -Seconds 5 }
exit 1
