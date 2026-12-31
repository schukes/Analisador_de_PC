# Coletor continuo de uso do processador e memoria - SOMENTE LEITURA.
# v2.0.7: total pela SOMA DO TEMPO DE CPU DOS PROCESSOS.
# Historico do defeito no PC real (Ryzen 5 5600G, 12 logicos):
#  - tempos brutos por nucleo (os.cpus): 89% em uso leve (~28%).
#  - contador de utilidade formatado: 94% (uso leve ~13%).
#  - tempo do processador formatado: 12% com o Gerenciador aberto,
#    84% com ele fechado (consulta cara contaminando a janela).
#  - contadores brutos de ocio por nucleo (v2.0.6): nucleos
#    100/68/100/73/100/40/100/43/100/100/100/100 em uso leve.
# O tempo ocioso acumulado de nucleo estacionado/dormindo nao
# avanca como tempo real, entao qualquer uso por nucleo derivado
# de ocio crava em 100%. Por nucleo nao ha fonte confiavel aqui;
# o programa declara indisponivel em vez de mostrar numero falso.
# Formula do Gerenciador de Tarefas atual para o total:
#   uso% = soma do tempo de CPU dos processos entre amostras
#          / (tempo decorrido x processadores logicos) x 100
# Tempo de CPU de processo so avanca quando o processo trabalha:
# nao depende de nucleo acordado, estacionamento ou frequencia.
# Coleta barata: somar TotalProcessorTime via .NET, sem o processo
# Idle (Id 0, cujo tempo e o ocio). Processo protegido/encerrado
# no meio da leitura e ignorado e contado em processosIgnorados.
# RAM (v2.0.9): consulta WMI de RAM so a cada 5 amostras
# (10 s), nao a cada 2 s - a consulta periodica tocava paginas
# e alimentava as listas que ela mede (relato real: RAM 40%
# com o Gerenciador aberto, 47% ao fechar). A soma de CPU
# continua a cada 2 s; nas amostras sem RAM os campos de RAM
# vao nulos e o programa mantem a ultima leitura (frescor
# de 25 s). A exibicao tambem exclui o cache modificado do
# "em uso" (ver cpu-windows.js), declarado na tela.
# RAM (v2.0.8): UMA consulta a
# Win32_PerfRawData_PerfOS_Memory com AvailableMBytes,
# AvailableBytes e as listas cruas (livre+zero, standby core/
# normal/reserva, modificado). Pela definicao, o disponivel e
# livre+zero+standby (modificado NAO entra); no print da v2.0.7
# o AvailableMBytes sozinho deu disponivel ~17,1 GB (usado
# 14,8/31,9 GB, 46%) contra ~20,0 GB da referencia do
# Gerenciador (11,9 GB/37%). O programa agora soma as listas
# em bytes e guarda todos os crus para o diagnostico.
# Total visivel (utilizavel, sem reserva de hardware) e soma
# dos pentes sao lidos UMA vez, antes do laco, so para o
# diagnostico - nao pesam em cada amostra.
# Erro vira linha JSON com etapa e mensagem, nunca silencio.
# Nomes WMI nao dependem do idioma do Windows.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Emitir($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
}
function Emitir-Erro($etapa, $erro) {
  $msg = [string]$erro.Exception.Message
  if ($msg.Length -gt 300) { $msg = $msg.Substring(0, 300) }
  Emitir ([ordered]@{ tipo = 'erro'; etapa = $etapa; mensagem = $msg })
}

function Texto-Numero($valor) {
  if ($null -eq $valor) { return $null }
  return ([double]$valor).ToString(
    'F0', [System.Globalization.CultureInfo]::InvariantCulture)
}

# Totais de RAM para o diagnostico, lidos uma vez (somente
# leitura): TotalVisibleMemorySize vem em KB e ja e o
# utilizavel (sem reserva de hardware); a soma de Capacity
# dos pentes e o instalado. Reserva = instalado - visivel.
$script:ramTotalVisivelKB = $null
$script:ramInstaladaBytes = $null
try {
  $osInfo = Get-CimInstance -ClassName 'Win32_OperatingSystem' `
    -Property TotalVisibleMemorySize | Select-Object -First 1
  if ($osInfo -and $osInfo.TotalVisibleMemorySize -gt 0) {
    $script:ramTotalVisivelKB = [double]$osInfo.TotalVisibleMemorySize
  }
} catch { Emitir-Erro 'ram-total-visivel' $_ }
try {
  $somaPentes = (@(Get-CimInstance -ClassName 'Win32_PhysicalMemory' `
    -Property Capacity) |
    Measure-Object -Property Capacity -Sum).Sum
  if ($somaPentes -gt 0) {
    $script:ramInstaladaBytes = [double]$somaPentes
  }
} catch { Emitir-Erro 'ram-instalada' $_ }

function Ler-AmostraProcessos($comRam) {
  $inicio = [DateTime]::UtcNow
  $somaSegundos = 0.0
  $contados = 0
  $ignorados = 0
  $processos = [System.Diagnostics.Process]::GetProcesses()
  try {
    foreach ($proc in $processos) {
      try {
        if ($proc.Id -eq 0) { continue } # Idle: tempo de ocio, fora
        $somaSegundos += $proc.TotalProcessorTime.TotalSeconds
        $contados++
      } catch { $ignorados++ }
      finally { $proc.Dispose() }
    }
  } finally {
    # GetProcesses devolve objetos novos; os nao visitados por uma
    # excecao fora do laco tambem precisam ser liberados.
    foreach ($proc in $processos) { try { $proc.Dispose() } catch {} }
  }
  if (-not $contados) { throw 'nenhum processo legivel para somar CPU' }
  $instanteMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $ramMB = $null; $fonteRam = $null
  $ramAvailableBytes = $null; $ramLivreZeroBytes = $null
  $ramStandbyCoreBytes = $null; $ramStandbyNormalBytes = $null
  $ramStandbyReserveBytes = $null; $ramModificadoBytes = $null
  if ($comRam) {
  try {
    # Uma consulta so: Available e listas do mesmo instante.
    $propriedadesRam = @('AvailableMBytes', 'AvailableBytes',
      'FreeAndZeroPageListBytes', 'StandbyCacheCoreBytes',
      'StandbyCacheNormalPriorityBytes',
      'StandbyCacheReserveBytes', 'ModifiedPageListBytes')
    $mem = Get-CimInstance `
      -ClassName 'Win32_PerfRawData_PerfOS_Memory' `
      -Property $propriedadesRam | Select-Object -First 1
    if (-not $mem) { throw 'classe de memoria vazia' }
    if ($null -ne $mem.AvailableMBytes) {
      $ramMB = [double]$mem.AvailableMBytes
      $fonteRam = 'contador do Windows'
    }
    $ramAvailableBytes = Texto-Numero $mem.AvailableBytes
    $ramLivreZeroBytes = Texto-Numero $mem.FreeAndZeroPageListBytes
    $ramStandbyCoreBytes = Texto-Numero $mem.StandbyCacheCoreBytes
    $ramStandbyNormalBytes = Texto-Numero `
      $mem.StandbyCacheNormalPriorityBytes
    $ramStandbyReserveBytes = Texto-Numero `
      $mem.StandbyCacheReserveBytes
    $ramModificadoBytes = Texto-Numero $mem.ModifiedPageListBytes
    if ($null -eq $ramMB -and $null -eq $ramAvailableBytes -and
        $null -eq $ramLivreZeroBytes) {
      throw 'AvailableMBytes, AvailableBytes e listas vazios'
    }
  } catch { Emitir-Erro 'ram' $_ }
  }
  return [ordered]@{
    tipo = 'amostra-processos'
    # Soma como texto com casas fixas: nao perder precisao no JSON.
    somaCpuProcessosSegundos = $somaSegundos.ToString(
      'F3', [System.Globalization.CultureInfo]::InvariantCulture)
    instanteMs = $instanteMs
    processadoresLogicos = [Environment]::ProcessorCount
    processosContados = $contados
    processosIgnorados = $ignorados
    memoriaDisponivelMB = $ramMB; fonteRam = $fonteRam
    # Crus de RAM (texto, sem perder precisao no JSON): o
    # programa soma livre+zero+standby e o diagnostico mostra
    # cada parcela, o modificado e os totais.
    ramAvailableMBytes = Texto-Numero $ramMB
    ramAvailableBytes = $ramAvailableBytes
    ramLivreZeroBytes = $ramLivreZeroBytes
    ramStandbyCoreBytes = $ramStandbyCoreBytes
    ramStandbyNormalBytes = $ramStandbyNormalBytes
    ramStandbyReserveBytes = $ramStandbyReserveBytes
    ramModificadoBytes = $ramModificadoBytes
    ramTotalVisivelKB = Texto-Numero $script:ramTotalVisivelKB
    ramInstaladaBytes = Texto-Numero $script:ramInstaladaBytes
    consultaMs = [int]([DateTime]::UtcNow - $inicio).TotalMilliseconds
  }
}

Emitir ([ordered]@{ tipo = 'status'; etapa = 'inicio'
                    mensagem = 'coletor de metricas iniciado (soma dos processos)' })
$amostraNumero = 0
while ($true) {
  Emitir ([ordered]@{ tipo = 'status'; etapa = 'consultando'
                      mensagem = 'somando tempo de CPU dos processos' })
  $inicio = [DateTime]::UtcNow
  # RAM na primeira amostra e depois a cada 5 (10 s).
  $comRam = ($amostraNumero % 5) -eq 0
  $amostraNumero++
  try { Emitir (Ler-AmostraProcessos $comRam) }
  catch { Emitir-Erro 'amostra-processos' $_ }
  $gasto = ([DateTime]::UtcNow - $inicio).TotalMilliseconds
  # Amostra a cada 2 s: janela longa o bastante para o custo da
  # propria soma (milissegundos) nao pesar na medicao.
  $espera = [int][math]::Max(500, 2000 - $gasto)
  Start-Sleep -Milliseconds $espera
}
