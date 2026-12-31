# Metricas extras ao vivo - SOMENTE LEITURA. Retorna JSON.
# GPU: contadores de desempenho, metodo do Gerenciador de Tarefas
# (soma por motor de cada placa e vale o motor mais usado).
# Rede: bytes acumulados so dos adaptadores fisicos ativos.
# Temperatura: zona termica ACPI, somente se a leitura real funcionar.
# Midia: sessao de midia do Windows (SMTC/WinRT), somente leitura:
# titulo, artista, aplicativo e estado (tocando/pausado) do que esta
# reproduzindo agora. Sem capa (evita imagem/base64 pesado a cada 10 s).
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# GPU (v2.0.1): antes somava todos os processos do motor 3D de todas
# as placas numa amostra unica - com placa dedicada + integrada isso
# dobrava e cravava em 100. Agora: duas amostras de 1 s (a primeira de
# um contador de uso nao vale), soma por motor de cada placa e vale o
# motor mais usado, como o Gerenciador de Tarefas mostra.
$gpuPct = $null
try {
  $leituras = Get-Counter '\GPU Engine(*)\Utilization Percentage' -SampleInterval 1 -MaxSamples 2 -ErrorAction Stop
  $ultima = @($leituras)[-1].CounterSamples
  $porMotor = @{}
  foreach ($amostra in $ultima) {
    if ($amostra.InstanceName -match 'luid_(.+?)_phys_\d+_eng_\d+_engtype_(.+)$') {
      $chave = $Matches[1] + '|' + $Matches[2]
      if (-not $porMotor.ContainsKey($chave)) { $porMotor[$chave] = 0.0 }
      $porMotor[$chave] += [double]$amostra.CookedValue
    }
  }
  if ($porMotor.Count) {
    $gpuPct = [math]::Min(100, [math]::Round(($porMotor.Values | Measure-Object -Maximum).Maximum))
  }
} catch { $gpuPct = $null }

# Rede (v2.0.1): antes somava TODOS os adaptadores, incluindo virtuais
# (VPN, maquina virtual, Bluetooth), contando o mesmo trafego duas
# vezes. Agora so adaptadores fisicos ativos; sem nenhum, cai para os
# ativos nao-loopback. A velocidade e a media do intervalo entre
# coletas (~10 s), calculada no programa pelo tempo real decorrido.
$redeRecebido = $null; $redeEnviado = $null
try {
  $adaptadores = @(Get-NetAdapter -Physical -ErrorAction Stop |
    Where-Object { $_.Status -eq 'Up' })
  if (-not $adaptadores.Count) {
    $adaptadores = @(Get-NetAdapter -ErrorAction Stop |
      Where-Object { $_.Status -eq 'Up' -and $_.InterfaceDescription -notmatch 'Loopback' })
  }
  $stats = @($adaptadores | ForEach-Object {
    Get-NetAdapterStatistics -Name $_.Name -ErrorAction SilentlyContinue })
  if ($stats.Count) {
    $redeRecebido = [double](($stats | Measure-Object ReceivedBytes -Sum).Sum)
    $redeEnviado  = [double](($stats | Measure-Object SentBytes -Sum).Sum)
  }
} catch { }

$tempCpu = $null
try {
  $zona = Get-CimInstance -Namespace 'root/wmi' -ClassName 'MSAcpi_ThermalZoneTemperature' -ErrorAction Stop |
          Select-Object -First 1
  if ($zona -and $zona.CurrentTemperature -gt 0) {
    $t = [math]::Round($zona.CurrentTemperature / 10 - 273.15, 1)
    if ($t -gt 0 -and $t -lt 130) { $tempCpu = $t }
  }
} catch { $tempCpu = $null }


# --- O que esta tocando agora (SMTC) ---
$midia = [ordered]@{ estado = 'nada'; titulo = $null; artista = $null; aplicativo = $null }
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime -ErrorAction Stop
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
  function Aguardar-WinRT($operacao, $tipoResultado) {
    $metodo = [System.WindowsRuntimeSystemExtensions].GetMethods() |
      Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } |
      Select-Object -First 1
    $tarefa = $metodo.MakeGenericMethod($tipoResultado).Invoke($null, @($operacao))
    if (-not $tarefa.Wait(3000)) { throw 'tempo esgotado' }
    return $tarefa.Result
  }
  $gerenciador = Aguardar-WinRT `
    ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) `
    ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  $sessao = $gerenciador.GetCurrentSession()
  if ($sessao) {
    $props = Aguardar-WinRT ($sessao.TryGetMediaPropertiesAsync()) `
      ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    $status = [string]$sessao.GetPlaybackInfo().PlaybackStatus
    $appBruto = [string]$sessao.SourceAppUserModelId
    $aplicativo = $appBruto
    if ($appBruto -match 'spotify') { $aplicativo = 'Spotify' }
    elseif ($appBruto -match 'msedge|microsoftedge') { $aplicativo = 'Microsoft Edge' }
    elseif ($appBruto -match 'chrome') { $aplicativo = 'Google Chrome' }
    elseif ($appBruto -match 'firefox') { $aplicativo = 'Firefox' }
    elseif ($appBruto -match 'vlc') { $aplicativo = 'VLC' }
    elseif ($appBruto -match 'zunemusic|windowsmediaplayer|wmplayer|mediaplayer') { $aplicativo = 'Media Player do Windows' }
    elseif ($appBruto -match 'foobar') { $aplicativo = 'foobar2000' }
    elseif ($appBruto -match 'deezer') { $aplicativo = 'Deezer' }
    elseif ($appBruto -match 'tidal') { $aplicativo = 'Tidal' }
    elseif ($appBruto) {
      $aplicativo = ($appBruto -split '[!\\]')[-1] -replace '\.exe$', ''
    }
    $midia = [ordered]@{
      estado = if ($status -eq 'Playing') { 'tocando' } elseif ($status -eq 'Paused') { 'pausado' } else { 'parado' }
      titulo = if ($props.Title) { [string]$props.Title } else { $null }
      artista = if ($props.Artist) { [string]$props.Artist } else { $null }
      aplicativo = if ($aplicativo) { $aplicativo } else { $null }
    }
    if (-not $midia.titulo -and $midia.estado -eq 'parado') { $midia.estado = 'nada' }
  }
} catch { $midia = [ordered]@{ estado = 'erro'; titulo = $null; artista = $null; aplicativo = $null } }

[ordered]@{
  gpuPct = $gpuPct
  redeRecebidoBytes = $redeRecebido
  redeEnviadoBytes = $redeEnviado
  temperaturaCpuC = $tempCpu
  midia = $midia
} | ConvertTo-Json -Compress
