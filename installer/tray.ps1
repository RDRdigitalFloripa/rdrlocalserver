# RDR Local - icone da bandeja + vigia do painel. Roda sem janela (via launcher.vbs).
param([switch]$NoOpen)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$inst = Split-Path -Parent $PSScriptRoot
$app  = Join-Path $inst 'app'
$node = Join-Path $inst 'runtime\node.exe'
$ico  = Join-Path $PSScriptRoot 'rdr-local.ico'
$data = Join-Path $env:ProgramData 'RDRLocal'
$logs = Join-Path $data 'logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$trayLog = Join-Path $logs 'tray.log'
function Log($m) { try { Add-Content -Path $trayLog -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m) } catch {} }

# Regras do vigia (puras, testadas em tests/watchdog.test.js) e porta real do painel (config\panel.port, gravada por ele ao subir).
. (Join-Path $PSScriptRoot 'watchdog.ps1')
$portFile = Join-Path $data 'config\panel.port'
function Get-Port { Read-PanelPort $portFile }
function Get-Url { 'http://127.0.0.1:' + (Get-Port) }
$ua = 'RDR-tray.ps1'

# Instancia unica: se ja existe, apenas abre o painel.
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Global\RDRLocalTray', [ref]$created)
if (-not $created) { if (-not $NoOpen) { Start-Process (Get-Url) }; exit 0 }

function Test-Port([int]$p, [int]$ms) {
  try {
    $c = New-Object Net.Sockets.TcpClient
    $r = $c.BeginConnect('127.0.0.1', $p, $null, $null)
    $ok = $r.AsyncWaitHandle.WaitOne($ms)
    if ($ok) { $c.EndConnect($r) }
    $c.Close(); return $ok
  } catch { return $false }
}
function Test-Panel { Test-Port (Get-Port) 1000 }
# Uma checagem so falhava a toa (maquina ocupada, retomada do sono): o vigia so conta "sem resposta" depois de 3 tentativas.
function Test-PanelRetry { for ($i = 0; $i -lt 3; $i++) { if (Test-Panel) { return $true }; Start-Sleep -Milliseconds 300 }; return $false }

$script:quitting = $false
$script:watch = New-WatchState

# Devolve $true so se de fato iniciou o painel (se ele ja estava respondendo, nao faz nada e devolve $false).
function Start-Server {
  if (Test-Panel) { return $false }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'cmd.exe'
  $out = Join-Path $logs 'panel.log'
  $psi.Arguments = '/c ""' + $node + '" "server.js" --no-open >> "' + $out + '" 2>&1"'
  $psi.WorkingDirectory = $app
  $psi.CreateNoWindow = $true
  $psi.UseShellExecute = $false
  $psi.EnvironmentVariables['RDR_HOME'] = $data
  $psi.EnvironmentVariables['RDR_LAUNCHER'] = (Join-Path $PSScriptRoot 'launcher.vbs')
  [void][System.Diagnostics.Process]::Start($psi)
  Log 'painel iniciado'
  return $true
}

function Stop-Server {
  try { Invoke-WebRequest -Uri ((Get-Url) + '/api/quit') -Method Post -Headers @{ 'X-RDR' = '1' } -UserAgent $ua -UseBasicParsing -TimeoutSec 5 | Out-Null } catch {}
  for ($i = 0; $i -lt 40; $i++) { if (-not (Test-Panel)) { break }; Start-Sleep -Milliseconds 700 }
  Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $node } | Stop-Process -Force -ErrorAction SilentlyContinue
}

function Wait-Panel([int]$sec) { for ($i = 0; $i -lt ($sec * 2); $i++) { if (Test-Panel) { return $true }; Start-Sleep -Milliseconds 500 }; return $false }

[System.Windows.Forms.Application]::EnableVisualStyles()
$icon = New-Object System.Windows.Forms.NotifyIcon
$icon.Icon = New-Object System.Drawing.Icon($ico)
$icon.Text = 'RDR Local Server'
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miOpen    = $menu.Items.Add('Abrir painel')
$miData    = $menu.Items.Add('Abrir pasta de dados')
$miRestart = $menu.Items.Add('Reiniciar o painel')
[void]$menu.Items.Add('-')
$miQuit    = $menu.Items.Add('Sair do RDR Local')
$icon.ContextMenuStrip = $menu
$icon.Visible = $true

$miOpen.add_Click({ Start-Process (Get-Url) })
$icon.add_DoubleClick({ Start-Process (Get-Url) })
$miData.add_Click({ Start-Process explorer.exe $data })
$miRestart.add_Click({
  $script:quitting = $true
  Log 'reinicio pedido pelo menu da bandeja'
  Stop-Server; [void](Start-Server)
  Set-WatchGrace $script:watch (Get-Date)   # reinicio pedido pelo usuario nunca e "queda": da tempo para o painel subir
  $script:quitting = $false
  $icon.ShowBalloonTip(2000, 'RDR Local', 'Painel reiniciado.', 'Info')
})
$miQuit.add_Click({
  $r = [System.Windows.Forms.MessageBox]::Show("Sair desliga o painel e todos os servicos (sites, bancos, e-mail).`nDeseja sair?", 'RDR Local', 'YesNo', 'Question')
  if ($r -ne 'Yes') { return }
  $script:quitting = $true
  Log 'saida pedida pelo menu da bandeja'
  $icon.Text = 'RDR Local - encerrando...'
  Stop-Server
  $icon.Visible = $false; $icon.Dispose()
  [System.Windows.Forms.Application]::Exit()
})

# Vigia (regras em watchdog.ps1): religa o painel se cair de verdade e avisa no maximo uma vez por queda.
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 6000
$timer.add_Tick({
  if ($script:quitting) { return }
  $r = Step-Watch $script:watch (Test-PanelRetry) (Get-Date)
  $script:watch = $r.State
  foreach ($a in $r.Actions) {
    switch ($a.Do) {
      'restart' {
        Log 'painel sem resposta, religando'
        if (-not (Start-Server)) { Log 'o painel ja tinha voltado; nada a religar' }
      }
      'balloon' { Log $a.Text; $icon.ShowBalloonTip($a.Ms, 'RDR Local', $a.Text, $a.Icon) }
      'giveup'  { Log 'vigia desistiu apos varias religadas'; $icon.ShowBalloonTip($a.Ms, 'RDR Local', $a.Text, $a.Icon); $timer.Stop() }
    }
  }
})

try {
  [void](Start-Server)
  Set-WatchGrace $script:watch (Get-Date)
  if (Wait-Panel 25) { if (-not $NoOpen) { Start-Process (Get-Url) } }
  else { $icon.ShowBalloonTip(6000, 'RDR Local', 'O painel nao respondeu. Veja logs\panel.log na pasta de dados.', 'Error') }
  $timer.Start()
  [System.Windows.Forms.Application]::Run()
} catch { Log ("erro: " + $_.Exception.Message) }
finally { try { $icon.Visible = $false; $icon.Dispose() } catch {}; try { $mutex.ReleaseMutex() } catch {} }
