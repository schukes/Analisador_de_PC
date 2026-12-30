# Metricas extras ao vivo - SOMENTE LEITURA. Retorna JSON.
# GPU: contadores de desempenho. Rede: bytes acumulados dos adaptadores.
# Temperatura: zona termica ACPI, somente se a leitura real funcionar.
# Midia: sessao de midia do Windows (SMTC/WinRT), somente leitura:
# titulo, artista, aplicativo e estado (tocando/pausado) do que esta
# reproduzindo agora. Sem capa (evita imagem/base64 pesado a cada 5 s).
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$gpuPct = $null
try {
  $amostras = (Get-Counter '\GPU Engine(*engtype_3D)\Utilization Percentage' -ErrorAction Stop).CounterSamples
  if ($amostras) {
    $soma = ($amostras | Measure-Object CookedValue -Sum).Sum
    $gpuPct = [math]::Min(100, [math]::Round($soma))
  }
} catch { $gpuPct = $null }

$redeRecebido = $null; $redeEnviado = $null
try {
  $stats = Get-NetAdapterStatistics -ErrorAction Stop
  $redeRecebido = [double](($stats | Measure-Object ReceivedBytes -Sum).Sum)
  $redeEnviado  = [double](($stats | Measure-Object SentBytes -Sum).Sum)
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
