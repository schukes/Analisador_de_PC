# Coletor continuo de uso do processador - SOMENTE LEITURA.
# v2.0.2: a fonte e o contador de desempenho do proprio Windows
# (Win32_PerfFormattedData_Counters_ProcessorInformation,
# PercentProcessorUtility) - o mesmo numero que o Gerenciador de
# Tarefas mostra, ja normalizado pela frequencia e pelo
# estacionamento de nucleos. Os tempos brutos de os.cpus() (Node)
# distorcem em nucleo estacionado/turbo no Ryzen: em uso leve real
# de ~28% eles mostravam media de ~91% com varios nucleos em 100%.
# Nomes de classe/propriedade WMI nao dependem do idioma do Windows.
# Processo persistente: uma consulta por segundo, uma linha JSON
# por amostra na saida padrao. A primeira amostra e descartada
# (contador formatado precisa de duas leituras para valer).
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$sessao = $null
try { $sessao = New-CimSession -ErrorAction Stop } catch { $sessao = $null }

function Ler-UsoCpu {
  $params = @{
    ClassName = 'Win32_PerfFormattedData_Counters_ProcessorInformation'
    Property  = @('Name', 'PercentProcessorUtility', 'PercentProcessorTime')
    ErrorAction = 'Stop'
  }
  if ($sessao) { $params.CimSession = $sessao }
  $instancias = @(Get-CimInstance @params)
  $total = $null
  $nucleos = @()
  foreach ($i in $instancias) {
    $nome = [string]$i.Name
    $utilidade = $i.PercentProcessorUtility
    if ($null -eq $utilidade) { $utilidade = $i.PercentProcessorTime }
    if ($null -eq $utilidade) { continue }
    $valor = [double]$utilidade
    if ($nome -eq '_Total') { $total = $valor }
    elseif ($nome -match '^(\d+),(\d+)$') {
      $nucleos += [pscustomobject]@{
        grupo = [int]$Matches[1]; indice = [int]$Matches[2]; valor = $valor
      }
    }
  }
  if ($null -eq $total -or -not $nucleos.Count) { return $null }
  $ordenados = @($nucleos | Sort-Object grupo, indice | ForEach-Object { $_.valor })
  # Memoria disponivel pelo contador do Windows (Available MBytes),
  # o mesmo "disponivel" do Gerenciador de Tarefas: em uso = total -
  # disponivel. A fonte anterior (memoria livre do sistema via Node)
  # contava ~2 GB a mais no PC real (13,7 GB mostrados x 11,6 GB do
  # Gerenciador).
  $disponivelMB = $null
  try {
    $paramsMem = @{
      ClassName = 'Win32_PerfFormattedData_PerfOS_Memory'
      Property  = @('AvailableMBytes')
      ErrorAction = 'Stop'
    }
    if ($sessao) { $paramsMem.CimSession = $sessao }
    $mem = Get-CimInstance @paramsMem | Select-Object -First 1
    if ($mem -and $null -ne $mem.AvailableMBytes) {
      $disponivelMB = [double]$mem.AvailableMBytes
    }
  } catch { $disponivelMB = $null }
  return [ordered]@{
    total = $total; nucleos = $ordenados
    memoriaDisponivelMB = $disponivelMB
  }
}

# Aquecimento: descarta a primeira leitura do contador formatado.
try { $null = Ler-UsoCpu } catch { }
Start-Sleep -Milliseconds 1000

while ($true) {
  $inicio = [DateTime]::UtcNow
  try {
    $leitura = Ler-UsoCpu
    if ($leitura) {
      [Console]::Out.WriteLine(($leitura | ConvertTo-Json -Compress))
      [Console]::Out.Flush()
    }
  } catch { }
  $gasto = ([DateTime]::UtcNow - $inicio).TotalMilliseconds
  $espera = [int][math]::Max(200, 1000 - $gasto)
  Start-Sleep -Milliseconds $espera
}
