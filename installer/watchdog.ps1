# RDR Local - regras do vigia do painel (tray.ps1). Funcoes PURAS: sem tela, sem rede e sem relogio proprio (a hora entra como
# parametro), por isso tests/watchdog.test.js consegue simular horas de falhas em segundos.
# Mantenha este arquivo so com ASCII: o PowerShell 5.1 le arquivo sem BOM como ANSI e estraga acentos.
#
# Regras (motivo: o vigia antigo testava a porta UMA vez, com limite de 0,5 s, religava e avisava a cada falha isolada):
#  - so considera o painel fora do ar depois de 2 checagens seguidas sem resposta;
#  - depois de religar, da 45 s de carencia para o painel abrir a porta (ele leva mais de 6 s para subir);
#  - no maximo 1 aviso por episodio: "religado" so quando o painel volta depois de mais de 30 s fora; quedas curtas ficam so no log;
#  - desiste depois de 3 religadas em 10 minutos, com um unico aviso de erro.
$script:WD = @{ FailsNeeded = 2; GraceSec = 45; QuietSec = 30; MaxRestarts = 3; WindowSec = 600 }

function New-WatchState {
  @{ Fails = 0; FirstFail = $null; GraceUntil = [datetime]::MinValue; Restarts = @(); EpisodeRestarts = 0; GaveUp = $false }
}

# Reinicio pedido pelo usuario (menu da bandeja) ou primeira subida: o painel precisa de tempo e nada disso e "queda".
function Set-WatchGrace($st, [datetime]$now) {
  $st.GraceUntil = $now.AddSeconds($script:WD.GraceSec); $st.Fails = 0; $st.FirstFail = $null; $st.EpisodeRestarts = 0
}

# Um passo do vigia. $alive = o painel respondeu agora. Devolve @{ State; Actions }; cada acao e uma hashtable com Do =
# 'restart' | 'balloon' | 'giveup' (balloon e giveup trazem Text, Icon e Ms). Quem chama executa as acoes.
function Step-Watch($st, [bool]$alive, [datetime]$now) {
  $acts = @()
  if ($st.GaveUp) { return @{ State = $st; Actions = $acts } }
  if ($alive) {
    if ($null -ne $st.FirstFail) {
      $secs = [int][math]::Round(($now - $st.FirstFail).TotalSeconds)
      if ($st.EpisodeRestarts -gt 0 -and $secs -ge $script:WD.QuietSec) {
        $acts += @{ Do = 'balloon'; Icon = 'Info'; Ms = 4000; Text = "O painel ficou fora do ar por $secs s e foi religado." }
      }
    }
    $st.Fails = 0; $st.FirstFail = $null; $st.EpisodeRestarts = 0
    return @{ State = $st; Actions = $acts }
  }
  if ($now -lt $st.GraceUntil) { return @{ State = $st; Actions = $acts } }
  $st.Fails++
  if ($null -eq $st.FirstFail) { $st.FirstFail = $now }
  if ($st.Fails -lt $script:WD.FailsNeeded) { return @{ State = $st; Actions = $acts } }
  $cut = $now.AddSeconds(-$script:WD.WindowSec)
  $st.Restarts = @($st.Restarts | Where-Object { $_ -gt $cut })
  if ($st.Restarts.Count -ge $script:WD.MaxRestarts) {
    $st.GaveUp = $true
    $acts += @{ Do = 'giveup'; Icon = 'Error'; Ms = 6000; Text = 'O painel nao esta subindo. Veja logs\panel.log na pasta de dados.' }
    return @{ State = $st; Actions = $acts }
  }
  $st.Restarts = @($st.Restarts) + $now
  $st.EpisodeRestarts++
  $st.GraceUntil = $now.AddSeconds($script:WD.GraceSec); $st.Fails = 0
  $acts += @{ Do = 'restart' }
  return @{ State = $st; Actions = $acts }
}

# Porta em que o painel realmente esta (o painel grava config\panel.port ao subir). Sem arquivo ou com conteudo invalido: 7070.
function Read-PanelPort([string]$file) {
  try {
    $t = ([IO.File]::ReadAllText($file)).Trim()
    if ($t -match '^\d{1,5}$') { $n = [int]$t; if ($n -ge 1 -and $n -le 65535) { return $n } }
  } catch {}
  return 7070
}
