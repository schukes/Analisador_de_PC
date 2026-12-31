# Analisador de PC - diagnostico avancado, SOMENTE LEITURA.
# Coleta detalhada local (CPU, GPU, RAM, discos/SMART, placa-mae/BIOS,
# bateria, Windows, rede e sensores) e imprime UM unico JSON no stdout.
# Nenhum comando altera o sistema: so consultas CIM/WMI, cmdlets Get-*,
# leitura de registro, netsh wlan show interfaces (sem chave de Wi-Fi)
# e nvidia-smi --query-gpu. Nada sai da maquina; serial/MAC/IP/UUID vao
# apenas neste JSON local, para exibicao na tela do proprio usuario.
# Cada secao tem { disponivel, erro, dados }: se uma fonte falhar, a
# secao declara o erro e as demais continuam. Valor ausente vira null,
# nunca um numero inventado. Compativel com Windows PowerShell 5.1.
# Arquivo em ASCII puro de proposito: sem BOM, o PS 5.1 le .ps1 como
# ANSI e acentos quebrariam (o app grava script grande em temp UTF-8).
$ErrorActionPreference = 'Continue'
$WarningPreference = 'SilentlyContinue'
$VerbosePreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

# ---------------- helpers ----------------
function Num($v) {
  if ($null -eq $v) { return $null }
  try { return [double]$v } catch { return $null }
}
function NumTexto($v) {
  # Numero vindo de texto (nvidia-smi, netsh): "[N/A]"/"N/A" viram null.
  if ($null -eq $v) { return $null }
  $s = ([string]$v).Trim() -replace '%', ''
  if ($s -eq '' -or $s -match 'N/A') { return $null }
  $n = 0.0
  $ok = [double]::TryParse($s,
    [System.Globalization.NumberStyles]::Float,
    [System.Globalization.CultureInfo]::InvariantCulture, [ref]$n)
  if ($ok) { return $n }
  return $null
}
function Txt($v) {
  if ($null -eq $v) { return $null }
  $s = ([string]$v).Trim()
  if ($s -eq '') { return $null }
  return $s
}
function BoolN($v) {
  if ($null -eq $v) { return $null }
  return [bool]$v
}
function Prop($obj, $nome) {
  # Propriedade opcional (varia por versao/driver): ausente vira null.
  if ($null -eq $obj) { return $null }
  $p = $obj.PSObject.Properties[$nome]
  if ($null -eq $p) { return $null }
  return $p.Value
}
function DataHora($v) {
  if ($null -eq $v) { return $null }
  try { return ([datetime]$v).ToString('yyyy-MM-dd HH:mm:ss') }
  catch { return $null }
}
function DataCurta($v) {
  if ($null -eq $v) { return $null }
  try { return ([datetime]$v).ToString('yyyy-MM-dd') }
  catch { return $null }
}
function MsgErro($ex) {
  $m = $null
  try { $m = [string]$ex.Exception.Message } catch { }
  if (-not $m) { $m = [string]$ex }
  $m = ($m -replace '\s+', ' ').Trim()
  if ($m.Length -gt 300) { $m = $m.Substring(0, 300) }
  return $m
}
function Nova-Secao($dados) {
  if ($null -eq $dados) { $dados = @() }
  return [ordered]@{ disponivel = $true; erro = $null; dados = $dados }
}
function SecaoErro($ex) {
  return [ordered]@{ disponivel = $false; erro = (MsgErro $ex); dados = $null }
}
function SecaoAusente($observacao) {
  # Ausencia esperada (sem bateria, sem Wi-Fi etc.): nao e erro.
  return [ordered]@{
    disponivel = $false; erro = $null; dados = $null
    observacao = $observacao
  }
}
function Truncar($v, $max) {
  $s = Txt $v
  if ($null -eq $s) { return $null }
  if ($s.Length -gt $max) { return $s.Substring(0, $max) }
  return $s
}

# ---------------- decodificadores (codigo -> texto; desconhecido = null) ----------------
function ArquiteturaCpu($codigo) {
  switch ([int]$codigo) {
    0 { 'x86' } 1 { 'MIPS' } 2 { 'Alpha' } 3 { 'PowerPC' }
    5 { 'ARM' } 6 { 'Itanium' } 9 { 'x64' } 12 { 'ARM64' }
    default { $null }
  }
}
function TipoMemoria($codigo) {
  # SMBIOSMemoryType (Win32_PhysicalMemory).
  switch ([int]$codigo) {
    20 { 'DDR' } 21 { 'DDR2' } 22 { 'DDR2 FB-DIMM' } 24 { 'DDR3' }
    26 { 'DDR4' } 27 { 'LPDDR' } 28 { 'LPDDR2' } 29 { 'LPDDR3' }
    30 { 'LPDDR4' } 34 { 'DDR5' } 35 { 'LPDDR5' }
    default { $null }
  }
}
function FormatoMemoria($codigo) {
  switch ([int]$codigo) {
    8 { 'DIMM' } 12 { 'SODIMM' } 13 { 'SRIMM' } 14 { 'SMD' }
    15 { 'SSMP' } 16 { 'QFP' } 17 { 'TQFP' } 18 { 'SOIC' }
    19 { 'LCC' } 20 { 'PLCC' } 21 { 'BGA' } 22 { 'FPBGA' }
    23 { 'LGA' } default { $null }
  }
}
function QuimicaBateria($codigo) {
  switch ([int]$codigo) {
    1 { 'Outra' } 2 { 'Desconhecida' } 3 { 'Chumbo-acido' }
    4 { 'NiCd' } 5 { 'NiMH' } 6 { 'Ion de litio' }
    7 { 'Polimero de litio' } 8 { 'Zinco-ar' }
    default { $null }
  }
}
function EstadoBateria($codigo) {
  switch ([int]$codigo) {
    1 { 'Descarregando' } 2 { 'Na tomada (sem carregar)' }
    3 { 'Carregada' } 4 { 'Baixa' } 5 { 'Critica' }
    6 { 'Carregando' } 7 { 'Carregando (alta)' }
    8 { 'Carregando (baixa)' } 9 { 'Carregando (critica)' }
    10 { 'Indefinido' } 11 { 'Parcialmente carregada' }
    default { $null }
  }
}
function TipoChassi($codigos) {
  $mapa = @{
    1 = 'Outro'; 2 = 'Desconhecido'; 3 = 'Desktop'; 4 = 'Desktop baixo'
    5 = 'Pizza box'; 6 = 'Mini torre'; 7 = 'Torre'; 8 = 'Portatil'
    9 = 'Notebook'; 10 = 'Notebook'; 11 = 'Handheld'; 12 = 'Docking'
    13 = 'Tudo-em-um'; 14 = 'Subnotebook'; 15 = 'Space-saving'
    16 = 'Lancheira'; 17 = 'Servidor torre'; 18 = 'Servidor expansao'
    19 = 'Subchassi'; 20 = 'Chassi expansao'; 21 = 'Chassi periferico'
    22 = 'Chassi armazenamento'; 23 = 'Rack'; 24 = 'Selado'
    30 = 'Tablet'; 31 = 'Conversivel'; 32 = 'Destacavel'
  }
  $nomes = @()
  foreach ($c in @($codigos)) {
    if ($null -ne $c -and $mapa.ContainsKey([int]$c)) {
      $nomes += $mapa[[int]$c]
    }
  }
  if ($nomes.Count -eq 0) { return $null }
  return ($nomes -join ', ')
}
function DescricaoErroDispositivo($codigo) {
  # ConfigManagerErrorCode (Win32_PnPEntity), os mais comuns.
  switch ([int]$codigo) {
    1 { 'Nao configurado corretamente' }
    3 { 'Driver corrompido ou memoria insuficiente' }
    10 { 'Nao pode iniciar' }
    12 { 'Recursos insuficientes (conflito)' }
    14 { 'Precisa reiniciar para funcionar' }
    16 { 'Nao foi possivel identificar todos os recursos' }
    18 { 'Reinstalar o driver' }
    19 { 'Registro corrompido' }
    21 { 'Removendo o dispositivo' }
    22 { 'Desativado' }
    24 { 'Nao presente, nao funcionando ou sem driver' }
    28 { 'Driver nao instalado' }
    29 { 'Desativado pelo firmware' }
    31 { 'Nao funciona corretamente (driver nao carregou)' }
    32 { 'Driver desativado' }
    33 { 'Nao foi possivel determinar os recursos' }
    34 { 'Configuracao manual necessaria' }
    35 { 'Firmware nao informou a configuracao' }
    36 { 'Conflito de IRQ' }
    37 { 'Driver nao inicializou' }
    38 { 'Driver anterior ainda na memoria' }
    39 { 'Driver nao carregou (corrompido ou ausente)' }
    40 { 'Nao acessou as informacoes no registro' }
    41 { 'Driver carregou, mas o dispositivo nao foi encontrado' }
    42 { 'Dispositivo duplicado' }
    43 { 'Parado por relatar problemas' }
    44 { 'Parado por aplicativo ou servico' }
    45 { 'Nao conectado' }
    46 { 'Nao acessivel (sistema desligando)' }
    47 { 'Preparado para remocao segura' }
    48 { 'Bloqueado por politica' }
    49 { 'Registro grande demais' }
    52 { 'Assinatura do driver nao verificada' }
    default { $null }
  }
}
function NomeAtributoSmart($id) {
  $mapa = @{
    1 = 'Taxa de erros de leitura'; 2 = 'Desempenho geral'
    3 = 'Tempo de partida do motor'; 4 = 'Partidas/paradas'
    5 = 'Setores realocados'; 7 = 'Taxa de erros de busca'
    8 = 'Desempenho de busca'; 9 = 'Horas ligado'
    10 = 'Tentativas de partida'; 11 = 'Recalibracoes'
    12 = 'Ciclos de liga/desliga'; 184 = 'Erros ponta a ponta'
    187 = 'Erros nao corrigidos relatados'
    188 = 'Timeout de comando'; 189 = 'Gravacoes fora do trilho'
    190 = 'Temperatura do fluxo de ar'; 192 = 'Desligamentos de emergencia'
    193 = 'Ciclos de estacionamento'; 194 = 'Temperatura'
    195 = 'Correcoes ECC de hardware'; 196 = 'Eventos de realocacao'
    197 = 'Setores pendentes'; 198 = 'Setores nao corrigiveis'
    199 = 'Erros CRC (cabo/interface)'; 231 = 'Vida util restante (SSD)'
    233 = 'Desgaste de midia (SSD)'; 241 = 'Total gravado'
    242 = 'Total lido'
  }
  if ($mapa.ContainsKey([int]$id)) { return $mapa[[int]$id] }
  return $null
}

# ---------------- administrador ----------------
$secaoAdmin = $null
try {
  $identidade = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identidade)
  $ehAdmin = $principal.IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
  $secaoAdmin = Nova-Secao ([ordered]@{
    administrador = [bool]$ehAdmin
    metodo = 'WindowsPrincipal.IsInRole(Administrator)'
    observacao = 'Sem administrador, SMART cru, alguns eventos e ' +
      'minidumps podem ficar indisponiveis (declarado em cada secao).'
  })
} catch { $secaoAdmin = SecaoErro $_ }

# ---------------- processador ----------------
$secaoCpu = $null
try {
  $cpus = @(Get-CimInstance Win32_Processor -ErrorAction Stop |
    ForEach-Object {
      $voltagem = $null
      # CurrentVoltage: bit 7 ligado = valor/10 em volts.
      if ($null -ne $_.CurrentVoltage -and ([int]$_.CurrentVoltage -band 128)) {
        $voltagem = [math]::Round(([int]$_.CurrentVoltage -band 127) / 10, 2)
      }
      [ordered]@{
        nome = Txt $_.Name
        fabricante = Txt $_.Manufacturer
        descricao = Txt $_.Description
        arquitetura = ArquiteturaCpu $_.Architecture
        nucleos = Num $_.NumberOfCores
        nucleosAtivados = Num $_.NumberOfEnabledCore
        threads = if ($_.ThreadCount) { Num $_.ThreadCount }
                  else { Num $_.NumberOfLogicalProcessors }
        clockAtualMHz = Num $_.CurrentClockSpeed
        clockMaxMHz = Num $_.MaxClockSpeed
        clockExternoMHz = Num $_.ExtClock
        cacheL2KB = Num $_.L2CacheSize
        cacheL2MHz = Num $_.L2CacheSpeed
        cacheL3KB = Num $_.L3CacheSize
        cacheL3MHz = Num $_.L3CacheSpeed
        soquete = Txt $_.SocketDesignation
        familia = Num $_.Family
        revisao = Txt $_.Revision
        stepping = Txt $_.Stepping
        idProcessador = Txt $_.ProcessorId
        numeroSerie = Txt $_.SerialNumber
        cargaPct = Num $_.LoadPercentage
        voltagemAtualV = $voltagem
        larguraDadosBits = Num $_.DataWidth
        larguraEnderecoBits = Num $_.AddressWidth
        virtualizacaoFirmware = BoolN $_.VirtualizationFirmwareEnabled
        traducaoEnderecoSegundoNivel =
          BoolN $_.SecondLevelAddressTranslationExtensions
        monitorMaquinaVirtual = BoolN $_.VMMonitorModeExtensions
        estado = Txt $_.Status
        codigoErroDispositivo = Num $_.ConfigManagerErrorCode
      }
    })
  if ($cpus.Count -eq 0) {
    $secaoCpu = SecaoAusente 'Nenhum processador retornado pelo Windows.'
  } else {
    $secaoCpu = Nova-Secao ([ordered]@{ processadores = $cpus })
  }
} catch { $secaoCpu = SecaoErro $_ }

# ---------------- GPUs ----------------
$secaoGpu = $null
try {
  # VRAM real pelo registro (AdapterRAM estoura em 4 GB em placas novas).
  $vramRegistro = @{}
  try {
    Get-ItemProperty -ErrorAction Stop `
      'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0*' |
      ForEach-Object {
        $qw = Prop $_ 'HardwareInformation.qwMemorySize'
        if ($_.DriverDesc -and $qw) {
          $vramRegistro[$_.DriverDesc] = [math]::Round($qw / 1GB, 1)
        }
      }
  } catch { }
  $gpus = @(Get-CimInstance Win32_VideoController -ErrorAction Stop |
    ForEach-Object {
      $vram = $null; $fonteVram = $null
      if ($_.Name -and $vramRegistro.ContainsKey($_.Name)) {
        $vram = $vramRegistro[$_.Name]; $fonteVram = 'registro'
      } elseif ($_.AdapterRAM -and $_.AdapterRAM -gt 0) {
        $vram = [math]::Round($_.AdapterRAM / 1GB, 1)
        $fonteVram = 'AdapterRAM (limitado a 4 GB)'
      }
      [ordered]@{
        nome = Txt $_.Name
        fabricante = Txt $_.AdapterCompatibility
        processadorVideo = Txt $_.VideoProcessor
        tipoDAC = Txt $_.AdapterDACType
        vramGB = $vram
        fonteVram = $fonteVram
        driverVersao = Txt $_.DriverVersion
        driverData = DataCurta $_.DriverDate
        driverInf = Txt $_.InfFilename
        driverSecaoInf = Txt $_.InfSection
        driversInstalados = Txt $_.InstalledDisplayDrivers
        resolucaoAtual = if ($_.CurrentHorizontalResolution) {
          "$($_.CurrentHorizontalResolution) x " +
          "$($_.CurrentVerticalResolution)"
        } else { $null }
        taxaAtualizacaoHz = Num $_.CurrentRefreshRate
        taxaMinimaHz = Num $_.MinRefreshRate
        taxaMaximaHz = Num $_.MaxRefreshRate
        bitsCor = Num $_.CurrentBitsPerPixel
        modoVideo = Txt $_.VideoModeDescription
        idPnp = Txt $_.PNPDeviceID
        estado = Txt $_.Status
        codigoErroDispositivo = Num $_.ConfigManagerErrorCode
      }
    })
  if ($gpus.Count -eq 0) {
    $secaoGpu = SecaoAusente 'Nenhuma placa de video retornada pelo Windows.'
  } else {
    $secaoGpu = Nova-Secao ([ordered]@{ gpus = $gpus })
  }
} catch { $secaoGpu = SecaoErro $_ }

# ---------------- memoria RAM (modulos) ----------------
$secaoMemoria = $null
try {
  $modulos = @(Get-CimInstance Win32_PhysicalMemory -ErrorAction Stop |
    ForEach-Object {
      [ordered]@{
        slot = Txt $_.DeviceLocator
        banco = Txt $_.BankLabel
        capacidadeBytes = Num $_.Capacity
        capacidadeGB = if ($_.Capacity) {
          [math]::Round($_.Capacity / 1GB, 1) } else { $null }
        tipo = TipoMemoria $_.SMBIOSMemoryType
        tipoCodigo = Num $_.SMBIOSMemoryType
        formato = FormatoMemoria $_.FormFactor
        velocidadeMHz = Num $_.Speed
        velocidadeConfiguradaMHz = Num $_.ConfiguredClockSpeed
        fabricante = Txt $_.Manufacturer
        modeloPeca = Txt $_.PartNumber
        numeroSerie = Txt $_.SerialNumber
        larguraDadosBits = Num $_.DataWidth
        larguraTotalBits = Num $_.TotalWidth
        voltagemConfiguradaV = if ($_.ConfiguredVoltage) {
          [math]::Round($_.ConfiguredVoltage / 1000, 2) } else { $null }
        voltagemMinimaV = if ($_.MinVoltage) {
          [math]::Round($_.MinVoltage / 1000, 2) } else { $null }
        voltagemMaximaV = if ($_.MaxVoltage) {
          [math]::Round($_.MaxVoltage / 1000, 2) } else { $null }
        posicaoEntrelacamento = Num $_.InterleavePosition
        rotulo = Txt $_.Tag
      }
    })
  $resumoRam = $null
  try {
    $arrayRam = Get-CimInstance Win32_PhysicalMemoryArray `
      -ErrorAction Stop | Select-Object -First 1
    if ($arrayRam) {
      $slots = Num $arrayRam.MemoryDevices
      $resumoRam = [ordered]@{
        slotsTotal = $slots
        slotsOcupados = $modulos.Count
        slotsLivres = if ($null -ne $slots) {
          [math]::Max(0, $slots - $modulos.Count) } else { $null }
        capacidadeMaximaGB = if ($arrayRam.MaxCapacity) {
          [math]::Round($arrayRam.MaxCapacity / 1MB, 1) } else { $null }
        correcaoErro = Num $arrayRam.MemoryErrorCorrection
      }
    }
  } catch { }
  $secaoMemoria = Nova-Secao ([ordered]@{
    resumo = $resumoRam
    modulos = $modulos
  })
} catch { $secaoMemoria = SecaoErro $_ }

# ---------------- discos fisicos + confiabilidade + SMART ----------------
function Converter-BytesSmart($bytes, $limiares) {
  # MSStorageDriver_FailurePredictData/Thresholds: VendorSpecific tem
  # 2 bytes de revisao + 30 registros de 12 bytes. Atributo: id,
  # flags(2), valor, pior, bruto(6). Limiar: id, limiar, resto zero.
  $lista = @()
  if ($null -eq $bytes) { return $lista }
  $b = @($bytes | ForEach-Object { [int]$_ })
  for ($i = 0; $i -lt 30; $i++) {
    $o = 2 + ($i * 12)
    if (($o + 11) -ge $b.Count) { break }
    $id = $b[$o]
    if ($id -eq 0) { continue }
    if ($limiares) {
      $lista += [ordered]@{
        atributoId = $id
        nome = NomeAtributoSmart $id
        limiar = $b[$o + 1]
      }
    } else {
      $bruto = [uint64]0
      for ($k = 5; $k -ge 0; $k--) {
        $bruto = ($bruto -shl 8) -bor [uint64]$b[$o + 5 + $k]
      }
      $lista += [ordered]@{
        atributoId = $id
        nome = NomeAtributoSmart $id
        valorNormalizado = $b[$o + 3]
        piorValor = $b[$o + 4]
        valorBruto = $bruto
        flags = ($b[$o + 1] -bor ($b[$o + 2] -shl 8))
      }
    }
  }
  return $lista
}

$secaoDiscos = $null
try {
  $fisicos = $null
  try {
    $listaFisicos = @(Get-PhysicalDisk -ErrorAction Stop |
      ForEach-Object {
        $disco = $_
        $confiabilidade = $null
        try {
          $rc = Get-StorageReliabilityCounter -PhysicalDisk $disco `
            -ErrorAction Stop | Select-Object -First 1
          if ($rc) {
            $confiabilidade = Nova-Secao ([ordered]@{
              temperaturaC = Num (Prop $rc 'Temperature')
              temperaturaMaximaC = Num (Prop $rc 'TemperatureMax')
              desgastePct = Num (Prop $rc 'Wear')
              horasLigado = Num (Prop $rc 'PowerOnHours')
              errosLeituraCorrigidos =
                Num (Prop $rc 'ReadErrorsCorrected')
              errosLeituraNaoCorrigidos =
                Num (Prop $rc 'ReadErrorsUncorrected')
              errosLeituraTotal = Num (Prop $rc 'ReadErrorsTotal')
              errosEscritaCorrigidos =
                Num (Prop $rc 'WriteErrorsCorrected')
              errosEscritaNaoCorrigidos =
                Num (Prop $rc 'WriteErrorsUncorrected')
              errosEscritaTotal = Num (Prop $rc 'WriteErrorsTotal')
              latenciaLeituraMaxMs = Num (Prop $rc 'ReadLatencyMax')
              latenciaEscritaMaxMs = Num (Prop $rc 'WriteLatencyMax')
              latenciaFlushMaxMs = Num (Prop $rc 'FlushLatencyMax')
              ciclosPartidaParada =
                Num (Prop $rc 'StartStopCycleCount')
              ciclosCargaDescarga =
                Num (Prop $rc 'LoadUnloadCycleCount')
            })
          } else {
            $confiabilidade = SecaoAusente `
              'Sem contador de confiabilidade para este disco.'
          }
        } catch { $confiabilidade = SecaoErro $_ }
        [ordered]@{
          nome = Txt $disco.FriendlyName
          modelo = Txt $disco.Model
          fabricante = Txt $disco.Manufacturer
          numeroSerie = Txt $disco.SerialNumber
          firmware = Txt $disco.FirmwareVersion
          tipoMidia = Txt $disco.MediaType
          barramento = Txt $disco.BusType
          tamanhoBytes = Num $disco.Size
          tamanhoGB = if ($disco.Size) {
            [math]::Round($disco.Size / 1GB, 1) } else { $null }
          saude = Txt $disco.HealthStatus
          statusOperacional = Txt (@($disco.OperationalStatus) -join ', ')
          rotacaoRpm = if ($disco.SpindleSpeed -and
              $disco.SpindleSpeed -gt 0) {
            Num $disco.SpindleSpeed } else { $null }
          tamanhoSetorLogico = Num $disco.LogicalSectorSize
          tamanhoSetorFisico = Num $disco.PhysicalSectorSize
          idUnico = Txt $disco.UniqueId
          confiabilidade = $confiabilidade
        }
      })
    $fisicos = Nova-Secao $listaFisicos
  } catch { $fisicos = SecaoErro $_ }

  $discosWindows = $null
  try {
    $listaWin = @(Get-Disk -ErrorAction Stop | ForEach-Object {
      [ordered]@{
        numero = Num $_.Number
        nome = Txt $_.FriendlyName
        numeroSerie = Txt $_.SerialNumber
        barramento = Txt $_.BusType
        estiloParticao = Txt $_.PartitionStyle
        tamanhoBytes = Num $_.Size
        tamanhoGB = if ($_.Size) {
          [math]::Round($_.Size / 1GB, 1) } else { $null }
        saude = Txt $_.HealthStatus
        statusOperacional = Txt $_.OperationalStatus
        somenteLeitura = BoolN $_.IsReadOnly
        discoSistema = BoolN $_.IsSystem
        discoBoot = BoolN $_.IsBoot
        numeroParticoes = Num $_.NumberOfPartitions
        firmware = Txt $_.FirmwareVersion
        caminho = Txt $_.Path
      }
    })
    $discosWindows = Nova-Secao $listaWin
  } catch { $discosWindows = SecaoErro $_ }

  $smart = $null
  try {
    # Previsao e atributos em try separados: uma fonte pode falhar
    # (ex.: sem administrador) sem derrubar a outra.
    $previsao = @()
    $erroPrevisao = $null
    try {
      $previsao = @(Get-CimInstance -Namespace 'root\wmi' `
        -ClassName 'MSStorageDriver_FailurePredictStatus' `
        -ErrorAction Stop | ForEach-Object {
          [ordered]@{
            instancia = Txt $_.InstanceName
            previsaoFalha = BoolN $_.PredictFailure
            motivoCodigo = Num $_.Reason
          }
        })
    } catch { $erroPrevisao = MsgErro $_ }
    $atributosPorDisco = @()
    $erroAtributos = $null
    try {
      $dadosCrus = @(Get-CimInstance -Namespace 'root\wmi' `
        -ClassName 'MSStorageDriver_FailurePredictData' `
        -ErrorAction Stop)
      $limiaresPorInstancia = @{}
      try {
        Get-CimInstance -Namespace 'root\wmi' `
          -ClassName 'MSStorageDriver_FailurePredictThresholds' `
          -ErrorAction Stop | ForEach-Object {
            $limiaresPorInstancia[[string]$_.InstanceName] =
              @(Converter-BytesSmart $_.VendorSpecific $true)
          }
      } catch { }
      $atributosPorDisco = @($dadosCrus | ForEach-Object {
        $lim = $null
        if ($limiaresPorInstancia.ContainsKey([string]$_.InstanceName)) {
          $lim = $limiaresPorInstancia[[string]$_.InstanceName]
        }
        [ordered]@{
          instancia = Txt $_.InstanceName
          atributos = @(Converter-BytesSmart $_.VendorSpecific $false)
          limiares = $lim
        }
      })
    } catch { $erroAtributos = MsgErro $_ }
    if ($previsao.Count -eq 0 -and $atributosPorDisco.Count -eq 0) {
      $detalhe = @($erroPrevisao, $erroAtributos) |
        Where-Object { $_ }
      $smart = SecaoAusente ('SMART via WMI nao retornou discos ' +
        '(comum em NVMe; veja o contador de confiabilidade). ' +
        ($detalhe -join ' | '))
    } else {
      $smart = Nova-Secao ([ordered]@{
        previsaoFalha = $previsao
        erroPrevisaoFalha = $erroPrevisao
        atributosCrus = $atributosPorDisco
        erroAtributosCrus = $erroAtributos
        observacao = 'Atributos crus sao do firmware do disco; ' +
          'valorBruto varia por fabricante.'
      })
    }
  } catch { $smart = SecaoErro $_ }

  $algumDisco = $fisicos.disponivel -or $discosWindows.disponivel -or
    $smart.disponivel
  $secaoDiscos = [ordered]@{
    disponivel = [bool]$algumDisco
    erro = if ($algumDisco) { $null } else { $fisicos.erro }
    dados = [ordered]@{
      fisicos = $fisicos
      discosWindows = $discosWindows
      smart = $smart
    }
  }
} catch { $secaoDiscos = SecaoErro $_ }

# ---------------- placa-mae / BIOS / computador / gabinete ----------------
$secaoPlaca = $null
try {
  $errosFontes = @()
  $placaMae = $null; $bios = $null; $computador = $null; $gabinete = $null
  try {
    $p = Get-CimInstance Win32_BaseBoard -ErrorAction Stop |
      Select-Object -First 1
    if ($p) {
      $placaMae = [ordered]@{
        fabricante = Txt $p.Manufacturer
        modelo = Txt $p.Product
        versao = Txt $p.Version
        numeroSerie = Txt $p.SerialNumber
        etiquetaAtivo = Txt $p.AssetTag
        configuracao = Txt (@($p.ConfigOptions) -join '; ')
        estado = Txt $p.Status
      }
    }
  } catch { $errosFontes += "Win32_BaseBoard: $(MsgErro $_)" }
  try {
    $b = Get-CimInstance Win32_BIOS -ErrorAction Stop |
      Select-Object -First 1
    if ($b) {
      $bios = [ordered]@{
        fabricante = Txt $b.Manufacturer
        versaoSmbios = Txt $b.SMBIOSBIOSVersion
        versaoBios = Txt (@($b.BIOSVersion) -join '; ')
        dataLancamento = DataCurta $b.ReleaseDate
        numeroSerie = Txt $b.SerialNumber
        smbiosMaior = Num $b.SMBIOSMajorVersion
        smbiosMenor = Num $b.SMBIOSMinorVersion
        versaoEmbutidaMaior = Num $b.EmbeddedControllerMajorVersion
        versaoEmbutidaMenor = Num $b.EmbeddedControllerMinorVersion
        idiomaAtual = Txt $b.CurrentLanguage
        estado = Txt $b.Status
      }
    }
  } catch { $errosFontes += "Win32_BIOS: $(MsgErro $_)" }
  try {
    $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction Stop |
      Select-Object -First 1
    $produto = $null
    try {
      $produto = Get-CimInstance Win32_ComputerSystemProduct `
        -ErrorAction Stop | Select-Object -First 1
    } catch { }
    if ($cs) {
      $computador = [ordered]@{
        fabricante = Txt $cs.Manufacturer
        modelo = Txt $cs.Model
        tipoCodigo = Num $cs.PCSystemType
        tipo = switch ([int]$cs.PCSystemType) {
          1 { 'Desktop' } 2 { 'Notebook' } 3 { 'Estacao de trabalho' }
          4 { 'Servidor' } 5 { 'SOHO' } 6 { 'PC de appliance' }
          7 { 'Servidor de desempenho' } 8 { 'Tablet' }
          default { $null }
        }
        familiaSistema = Txt $cs.SystemFamily
        numeroSku = Txt $cs.SystemSKUNumber
        produtoNome = if ($produto) { Txt $produto.Name } else { $null }
        produtoVersao = if ($produto) {
          Txt $produto.Version } else { $null }
        numeroIdentificacao = if ($produto) {
          Txt $produto.IdentifyingNumber } else { $null }
        uuid = if ($produto) { Txt $produto.UUID } else { $null }
        processadoresFisicos = Num $cs.NumberOfProcessors
        processadoresLogicos = Num $cs.NumberOfLogicalProcessors
        hipervisorPresente = BoolN $cs.HypervisorPresent
      }
    }
  } catch { $errosFontes += "Win32_ComputerSystem: $(MsgErro $_)" }
  try {
    $g = Get-CimInstance Win32_SystemEnclosure -ErrorAction Stop |
      Select-Object -First 1
    if ($g) {
      $gabinete = [ordered]@{
        fabricante = Txt $g.Manufacturer
        modelo = Txt $g.Model
        tipo = TipoChassi $g.ChassisTypes
        numeroSerie = Txt $g.SerialNumber
        etiquetaAtivo = Txt $g.AssetTagNumber
        estado = Txt $g.Status
        alarmeAudivel = Num $g.AudibleAlarm
        alarmeVisual = Num $g.VisibleAlarm
        travaSeguranca = Num $g.SecurityStatus
      }
    }
  } catch { $errosFontes += "Win32_SystemEnclosure: $(MsgErro $_)" }

  if ($null -eq $placaMae -and $null -eq $bios) {
    $secaoPlaca = [ordered]@{
      disponivel = $false
      erro = ($errosFontes -join ' | ')
      dados = $null
    }
  } else {
    $secaoPlaca = Nova-Secao ([ordered]@{
      placaMae = $placaMae
      bios = $bios
      computador = $computador
      gabinete = $gabinete
      errosFontes = $errosFontes
    })
  }
} catch { $secaoPlaca = SecaoErro $_ }

# ---------------- bateria detalhada ----------------
$secaoBateria = $null
try {
  $win32Bat = @()
  try {
    $win32Bat = @(Get-CimInstance Win32_Battery -ErrorAction Stop)
  } catch { }
  # Classes root\wmi (nem todo notebook expoe todas).
  $wmi = @{}
  $errosWmi = @()
  foreach ($classe in @('BatteryStaticData',
      'BatteryFullChargedCapacity', 'BatteryCycleCount',
      'BatteryStatus')) {
    try {
      $wmi[$classe] = @(Get-CimInstance -Namespace 'root\wmi' `
        -ClassName $classe -ErrorAction Stop)
    } catch {
      $wmi[$classe] = @()
      $errosWmi += "${classe}: $(MsgErro $_)"
    }
  }
  $totalBat = [math]::Max($win32Bat.Count,
    $wmi['BatteryStaticData'].Count)
  if ($totalBat -eq 0) {
    $secaoBateria = SecaoAusente `
      'Nenhuma bateria detectada (desktop ou bateria nao exposta).'
  } else {
    $baterias = @()
    for ($i = 0; $i -lt $totalBat; $i++) {
      $wb = if ($i -lt $win32Bat.Count) { $win32Bat[$i] } else { $null }
      $estatica = if ($i -lt $wmi['BatteryStaticData'].Count) {
        $wmi['BatteryStaticData'][$i] } else { $null }
      $cheia = if ($i -lt $wmi['BatteryFullChargedCapacity'].Count) {
        $wmi['BatteryFullChargedCapacity'][$i] } else { $null }
      $ciclosObj = if ($i -lt $wmi['BatteryCycleCount'].Count) {
        $wmi['BatteryCycleCount'][$i] } else { $null }
      $estadoObj = if ($i -lt $wmi['BatteryStatus'].Count) {
        $wmi['BatteryStatus'][$i] } else { $null }
      $projeto = if ($estatica) {
        Num $estatica.DesignedCapacity } else { $null }
      $capCheia = if ($cheia) {
        Num $cheia.FullChargedCapacity } else { $null }
      $saude = $null
      if ($projeto -and $projeto -gt 0 -and $capCheia) {
        $saude = [math]::Round(100.0 * $capCheia / $projeto, 1)
      }
      $baterias += [ordered]@{
        nome = if ($wb) { Txt $wb.Name } else { $null }
        nomeDispositivo = if ($estatica) {
          Txt $estatica.DeviceName } else { $null }
        fabricante = if ($estatica) {
          Txt $estatica.ManufactureName } else { $null }
        numeroSerie = if ($estatica) {
          Txt $estatica.SerialNumber } else { $null }
        quimica = if ($wb) { QuimicaBateria $wb.Chemistry } else { $null }
        cargaPct = if ($wb) {
          Num $wb.EstimatedChargeRemaining } else { $null }
        estado = if ($wb) { EstadoBateria $wb.BatteryStatus }
                 else { $null }
        minutosRestantes = if ($wb -and $wb.EstimatedRunTime -and
            $wb.EstimatedRunTime -lt 71582788) {
          Num $wb.EstimatedRunTime } else { $null }
        capacidadeProjetoMWh = $projeto
        capacidadeCheiaMWh = $capCheia
        saudePctCalculada = $saude
        ciclos = if ($ciclosObj) {
          Num $ciclosObj.CycleCount } else { $null }
        capacidadeRestanteMWh = if ($estadoObj) {
          Num $estadoObj.RemainingCapacity } else { $null }
        voltagemAtualMV = if ($estadoObj) {
          Num $estadoObj.Voltage } else { $null }
        taxaCargaMW = if ($estadoObj) {
          Num $estadoObj.ChargeRate } else { $null }
        taxaDescargaMW = if ($estadoObj) {
          Num $estadoObj.DischargeRate } else { $null }
        naTomada = if ($estadoObj) {
          BoolN $estadoObj.PowerOnline } else { $null }
        carregando = if ($estadoObj) {
          BoolN $estadoObj.Charging } else { $null }
        descarregando = if ($estadoObj) {
          BoolN $estadoObj.Discharging } else { $null }
        idPnp = if ($wb) { Txt $wb.PNPDeviceID } else { $null }
        estadoDispositivo = if ($wb) { Txt $wb.Status } else { $null }
      }
    }
    $secaoBateria = Nova-Secao ([ordered]@{
      baterias = $baterias
      errosFontesWmi = $errosWmi
      observacao = 'saudePctCalculada = capacidadeCheia/projeto; ' +
        'null quando o firmware nao expoe as capacidades.'
    })
  }
} catch { $secaoBateria = SecaoErro $_ }

# ---------------- Windows ----------------
$secaoWindows = $null
try {
  # --- sistema / edicao / build / uptime ---
  $winSistema = $null
  try {
    $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop |
      Select-Object -First 1
    $reg = $null
    try {
      $reg = Get-ItemProperty -ErrorAction Stop `
        'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    } catch { }
    $boot = $null; $uptimeSeg = $null
    if ($os.LastBootUpTime) {
      $boot = DataHora $os.LastBootUpTime
      $uptimeSeg = [math]::Round(
        ((Get-Date) - [datetime]$os.LastBootUpTime).TotalSeconds)
    }
    $ubr = if ($reg) { Prop $reg 'UBR' } else { $null }
    $buildCompleta = Txt $os.BuildNumber
    if ($buildCompleta -and $null -ne $ubr) {
      $buildCompleta = "$buildCompleta.$ubr"
    }
    $winSistema = Nova-Secao ([ordered]@{
      nome = Txt $os.Caption
      edicao = if ($reg) { Txt (Prop $reg 'EditionID') } else { $null }
      versaoExibicao = if ($reg) {
        Txt (Prop $reg 'DisplayVersion') } else { $null }
      versao = Txt $os.Version
      build = Txt $os.BuildNumber
      buildCompleta = $buildCompleta
      arquitetura = Txt $os.OSArchitecture
      idiomaCodigo = Num $os.OSLanguage
      idiomasMui = @($os.MUILanguages | ForEach-Object { Txt $_ })
      instaladoEm = DataHora $os.InstallDate
      ultimoBoot = $boot
      tempoLigadoSegundos = $uptimeSeg
      tempoLigadoHoras = if ($null -ne $uptimeSeg) {
        [math]::Round($uptimeSeg / 3600, 1) } else { $null }
      diretorioWindows = Txt $os.WindowsDirectory
      unidadeSistema = Txt $os.SystemDrive
      processosEmExecucao = Num $os.NumberOfProcesses
      usuariosLogados = Num $os.NumberOfUsers
      memoriaVisivelTotalGB = if ($os.TotalVisibleMemorySize) {
        [math]::Round($os.TotalVisibleMemorySize / 1MB, 1) } else { $null }
      estado = Txt $os.Status
    })
  } catch { $winSistema = SecaoErro $_ }

  # --- hotfixes ---
  $winHotfix = $null
  try {
    $todos = @(Get-HotFix -ErrorAction Stop)
    $ordenados = @($todos | Sort-Object {
      try { [datetime]$_.InstalledOn } catch { [datetime]::MinValue }
    } -Descending | Select-Object -First 50 | ForEach-Object {
      [ordered]@{
        codigo = Txt $_.HotFixID
        descricao = Txt $_.Description
        instaladoEm = DataCurta $_.InstalledOn
      }
    })
    $winHotfix = Nova-Secao ([ordered]@{
      total = $todos.Count
      listados = $ordenados.Count
      limite = 50
      hotfixes = $ordenados
    })
  } catch { $winHotfix = SecaoErro $_ }

  # --- Defender ---
  $winDefender = $null
  try {
    $def = Get-MpComputerStatus -ErrorAction Stop
    $servicoDef = $null
    try {
      $svc = Get-Service -Name 'WinDefend' -ErrorAction Stop
      $servicoDef = [ordered]@{
        estado = Txt $svc.Status
        tipoInicio = Txt $svc.StartType
      }
    } catch { }
    $winDefender = Nova-Secao ([ordered]@{
      antivirusAtivo = BoolN $def.AntivirusEnabled
      antispywareAtivo = BoolN $def.AntispywareEnabled
      servicoAtivo = BoolN $def.AMServiceEnabled
      protecaoTempoReal = BoolN $def.RealTimeProtectionEnabled
      monitoramentoComportamento = BoolN $def.BehaviorMonitorEnabled
      protecaoDownloads = BoolN $def.IoavProtectionEnabled
      protecaoRede = BoolN $def.NISEnabled
      protecaoAcesso = BoolN $def.OnAccessProtectionEnabled
      protecaoContraAdulteracao = BoolN $def.IsTamperProtected
      modoExecucao = Txt $def.AMRunningMode
      assinaturasDesatualizadas =
        BoolN $def.DefenderSignaturesOutOfDate
      assinaturaAntivirusVersao =
        Txt $def.AntivirusSignatureVersion
      assinaturaAntivirusAtualizadaEm =
        DataHora $def.AntivirusSignatureLastUpdated
      assinaturaAntispywareVersao =
        Txt $def.AntispywareSignatureVersion
      assinaturaAntispywareAtualizadaEm =
        DataHora $def.AntispywareSignatureLastUpdated
      ultimaVerificacaoRapidaFim = DataHora $def.QuickScanEndTime
      ultimaVerificacaoCompletaFim = DataHora $def.FullScanEndTime
      servicoWinDefend = $servicoDef
    })
  } catch { $winDefender = SecaoErro $_ }

  # --- Firewall ---
  $winFirewall = $null
  try {
    $perfis = @(Get-NetFirewallProfile -ErrorAction Stop |
      ForEach-Object {
        [ordered]@{
          perfil = Txt $_.Name
          habilitado = BoolN $_.Enabled
          acaoPadraoEntrada = Txt $_.DefaultInboundAction
          acaoPadraoSaida = Txt $_.DefaultOutboundAction
          bloquearNotificacoes = BoolN $_.NotifyOnListen
          logPermitidos = BoolN $_.LogAllowed
          logBloqueados = BoolN $_.LogBlocked
        }
      })
    $servicoFw = $null
    try {
      $svc = Get-Service -Name 'mpssvc' -ErrorAction Stop
      $servicoFw = [ordered]@{
        estado = Txt $svc.Status
        tipoInicio = Txt $svc.StartType
      }
    } catch { }
    $winFirewall = Nova-Secao ([ordered]@{
      perfis = $perfis
      servicoMpssvc = $servicoFw
    })
  } catch { $winFirewall = SecaoErro $_ }

  # --- eventos criticos/erros recentes (limitado) ---
  $winEventos = $null
  try {
    $desde = (Get-Date).AddDays(-7)
    $eventos = @()
    try {
      $eventos = @(Get-WinEvent -ErrorAction Stop -MaxEvents 50 `
        -FilterHashtable @{
          LogName = @('System', 'Application')
          Level = @(1, 2)
          StartTime = $desde
        })
    } catch {
      # "Nenhum evento" nao e falha de coleta.
      if ($_.Exception.Message -match 'No events|Nenhum evento') {
        $eventos = @()
      } else { throw }
    }
    $listaEventos = @($eventos | ForEach-Object {
      [ordered]@{
        dataHora = DataHora $_.TimeCreated
        log = Txt $_.LogName
        nivel = if ($_.LevelDisplayName) {
          Txt $_.LevelDisplayName } else { Num $_.Level }
        id = Num $_.Id
        provedor = Txt $_.ProviderName
        mensagem = Truncar $_.Message 500
      }
    })
    $winEventos = Nova-Secao ([ordered]@{
      janelaDias = 7
      limite = 50
      niveis = '1=Critico, 2=Erro (System e Application)'
      retornados = $listaEventos.Count
      eventos = $listaEventos
    })
  } catch { $winEventos = SecaoErro $_ }

  # --- telas azuis (BugCheck) + minidumps ---
  $winBugCheck = $null
  try {
    $desdeBc = (Get-Date).AddDays(-180)
    $eventosBc = @()
    try {
      $eventosBc = @(Get-WinEvent -ErrorAction Stop -MaxEvents 20 `
        -FilterHashtable @{
          LogName = 'System'
          ProviderName = 'Microsoft-Windows-WER-SystemErrorReporting'
          Id = 1001
          StartTime = $desdeBc
        })
    } catch {
      if ($_.Exception.Message -match 'No events|Nenhum evento') {
        $eventosBc = @()
      } else { throw }
    }
    $listaBc = @($eventosBc | ForEach-Object {
      $codigo = $null
      if ($_.Message -match '0x[0-9a-fA-F]{1,16}') {
        $codigo = $Matches[0]
      }
      [ordered]@{
        dataHora = DataHora $_.TimeCreated
        codigoBugCheck = $codigo
        mensagem = Truncar $_.Message 500
      }
    })
    $minidumps = $null
    try {
      $pastaDump = Join-Path $env:SystemRoot 'Minidump'
      $arquivos = @(Get-ChildItem -LiteralPath $pastaDump `
        -Filter '*.dmp' -ErrorAction Stop |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 20 | ForEach-Object {
          [ordered]@{
            arquivo = Txt $_.Name
            modificadoEm = DataHora $_.LastWriteTime
            tamanhoBytes = Num $_.Length
          }
        })
      $minidumps = Nova-Secao $arquivos
    } catch {
      # Pasta ausente = nunca houve tela azul gravada; sem acesso =
      # erro declarado (costuma exigir administrador).
      if ($_.Exception -is
          [System.Management.Automation.ItemNotFoundException]) {
        $minidumps = SecaoAusente 'Pasta Minidump nao existe.'
      } else { $minidumps = SecaoErro $_ }
    }
    $winBugCheck = Nova-Secao ([ordered]@{
      janelaDias = 180
      limite = 20
      fonte = 'Evento 1001 (WER-SystemErrorReporting) no log System'
      telasAzuis = $listaBc
      minidumps = $minidumps
    })
  } catch { $winBugCheck = SecaoErro $_ }

  # --- dispositivos com erro + drivers com problema ---
  $winDispositivos = $null
  $winDrivers = $null
  $idsComErro = @{}
  try {
    $comErro = @(Get-CimInstance Win32_PnPEntity -ErrorAction Stop `
      -Property Name, PNPClass, Manufacturer,
        ConfigManagerErrorCode, PNPDeviceID, Status, DeviceID |
      Where-Object {
        $_.ConfigManagerErrorCode -and
        $_.ConfigManagerErrorCode -ne 0
      } | Select-Object -First 50)
    foreach ($d in $comErro) {
      if ($d.DeviceID) { $idsComErro[[string]$d.DeviceID] = $true }
    }
    $listaDisp = @($comErro | ForEach-Object {
      [ordered]@{
        nome = Txt $_.Name
        classe = Txt $_.PNPClass
        fabricante = Txt $_.Manufacturer
        codigoErro = Num $_.ConfigManagerErrorCode
        descricaoErro = DescricaoErroDispositivo `
          $_.ConfigManagerErrorCode
        idPnp = Txt $_.PNPDeviceID
        estado = Txt $_.Status
      }
    })
    $winDispositivos = Nova-Secao ([ordered]@{
      limite = 50
      dispositivos = $listaDisp
    })
  } catch { $winDispositivos = SecaoErro $_ }

  try {
    $assinados = @(Get-CimInstance Win32_PnPSignedDriver `
      -ErrorAction Stop `
      -Property DeviceID, DeviceName, DriverVersion, DriverDate,
        Manufacturer, InfName, IsSigned, DriverProviderName,
        DeviceClass)
    $problema = @($assinados | Where-Object {
      ($_.DeviceID -and $idsComErro.ContainsKey([string]$_.DeviceID)) -or
      ($_.IsSigned -eq $false)
    } | Select-Object -First 50 | ForEach-Object {
      [ordered]@{
        dispositivo = Txt $_.DeviceName
        classe = Txt $_.DeviceClass
        fabricante = Txt $_.Manufacturer
        provedorDriver = Txt $_.DriverProviderName
        versao = Txt $_.DriverVersion
        data = DataCurta $_.DriverDate
        arquivoInf = Txt $_.InfName
        assinado = BoolN $_.IsSigned
        dispositivoComErro = [bool]($_.DeviceID -and
          $idsComErro.ContainsKey([string]$_.DeviceID))
        idDispositivo = Txt $_.DeviceID
      }
    })
    $winDrivers = Nova-Secao ([ordered]@{
      criterio = 'Driver de dispositivo com erro ou nao assinado'
      limite = 50
      totalDriversAssinados = $assinados.Count
      drivers = $problema
    })
  } catch { $winDrivers = SecaoErro $_ }

  $secaoWindows = [ordered]@{
    disponivel = [bool]$winSistema.disponivel
    erro = $winSistema.erro
    dados = [ordered]@{
      sistema = $winSistema
      hotfixes = $winHotfix
      defender = $winDefender
      firewall = $winFirewall
      eventosRecentes = $winEventos
      telasAzuis = $winBugCheck
      dispositivosComErro = $winDispositivos
      driversComProblema = $winDrivers
    }
  }
} catch { $secaoWindows = SecaoErro $_ }

# ---------------- rede completa ----------------
$secaoRede = $null
try {
  $adaptadoresSecao = $null
  try {
    $adaptadores = @(Get-NetAdapter -ErrorAction Stop)
    # Fontes complementares: cada uma em try proprio; se falhar, os
    # campos correspondentes ficam null e a fonte entra em errosFontes.
    $errosRede = @()
    $ipsPorInterface = @{}
    try {
      Get-NetIPAddress -ErrorAction Stop | ForEach-Object {
        $chave = [string]$_.InterfaceIndex
        if (-not $ipsPorInterface.ContainsKey($chave)) {
          $ipsPorInterface[$chave] = @()
        }
        $ipsPorInterface[$chave] += $_
      }
    } catch { $errosRede += "Get-NetIPAddress: $(MsgErro $_)" }
    $gatewayPorInterface = @{}
    try {
      Get-NetRoute -ErrorAction Stop |
        Where-Object {
          $_.DestinationPrefix -eq '0.0.0.0/0' -or
          $_.DestinationPrefix -eq '::/0'
        } | Sort-Object RouteMetric | ForEach-Object {
          $chave = [string]$_.InterfaceIndex
          if (-not $gatewayPorInterface.ContainsKey($chave)) {
            $gatewayPorInterface[$chave] = @{}
          }
          $familia = if ($_.DestinationPrefix -eq '::/0') {
            'ipv6' } else { 'ipv4' }
          if (-not $gatewayPorInterface[$chave].ContainsKey($familia)) {
            $gatewayPorInterface[$chave][$familia] = Txt $_.NextHop
          }
        }
    } catch { $errosRede += "Get-NetRoute: $(MsgErro $_)" }
    $dnsPorInterface = @{}
    try {
      Get-DnsClientServerAddress -ErrorAction Stop |
        ForEach-Object {
          $chave = [string]$_.InterfaceIndex
          if (-not $dnsPorInterface.ContainsKey($chave)) {
            $dnsPorInterface[$chave] = @()
          }
          foreach ($srv in @($_.ServerAddresses)) {
            if ($srv -and
                $dnsPorInterface[$chave] -notcontains $srv) {
              $dnsPorInterface[$chave] += $srv
            }
          }
        }
    } catch {
      $errosRede += "Get-DnsClientServerAddress: $(MsgErro $_)"
    }
    $dhcpInterface = @{}
    try {
      Get-NetIPInterface -ErrorAction Stop | ForEach-Object {
        $chave = [string]$_.InterfaceIndex
        if (-not $dhcpInterface.ContainsKey($chave)) {
          $dhcpInterface[$chave] = @{}
        }
        $familia = if ([string]$_.AddressFamily -eq 'IPv6') {
          'ipv6' } else { 'ipv4' }
        $dhcpInterface[$chave][$familia] = [ordered]@{
          dhcp = Txt $_.Dhcp
          metrica = Num $_.InterfaceMetric
          estadoConexao = Txt $_.ConnectionState
          mtuBytes = Num $_.NlMtu
        }
      }
    } catch { $errosRede += "Get-NetIPInterface: $(MsgErro $_)" }
    $configWmi = @{}
    try {
      Get-CimInstance Win32_NetworkAdapterConfiguration `
        -ErrorAction Stop |
        Where-Object { $_.IPEnabled } | ForEach-Object {
          if ($null -ne $_.InterfaceIndex) {
            $configWmi[[string]$_.InterfaceIndex] = $_
          }
        }
    } catch {
      $errosRede += "Win32_NetworkAdapterConfiguration: $(MsgErro $_)"
    }

    $listaAdaptadores = @($adaptadores | ForEach-Object {
      $ad = $_
      $chave = [string]$ad.ifIndex
      $ipv4 = @(); $ipv6 = @()
      if ($ipsPorInterface.ContainsKey($chave)) {
        foreach ($ip in $ipsPorInterface[$chave]) {
          $item = [ordered]@{
            endereco = Txt $ip.IPAddress
            prefixo = Num $ip.PrefixLength
            origem = Txt $ip.AddressOrigin
            estado = Txt $ip.AddressState
            tipo = Txt $ip.Type
          }
          if ([string]$ip.AddressFamily -eq 'IPv6') {
            $ipv6 += $item
          } else { $ipv4 += $item }
        }
      }
      $gw4 = $null; $gw6 = $null
      if ($gatewayPorInterface.ContainsKey($chave)) {
        if ($gatewayPorInterface[$chave].ContainsKey('ipv4')) {
          $gw4 = $gatewayPorInterface[$chave]['ipv4']
        }
        if ($gatewayPorInterface[$chave].ContainsKey('ipv6')) {
          $gw6 = $gatewayPorInterface[$chave]['ipv6']
        }
      }
      $dns = @()
      if ($dnsPorInterface.ContainsKey($chave)) {
        $dns = @($dnsPorInterface[$chave])
      }
      $dhcp = $null
      if ($configWmi.ContainsKey($chave)) {
        $cfg = $configWmi[$chave]
        $dhcp = [ordered]@{
          habilitado = BoolN $cfg.DHCPEnabled
          servidor = Txt $cfg.DHCPServer
          concessaoObtidaEm = DataHora $cfg.DHCPLeaseObtained
          concessaoExpiraEm = DataHora $cfg.DHCPLeaseExpires
          dominioDns = Txt $cfg.DNSDomain
          sufixosDns = @($cfg.DNSDomainSuffixSearchOrder |
            ForEach-Object { Txt $_ })
        }
      }
      [ordered]@{
        nome = Txt $ad.Name
        descricao = Txt $ad.InterfaceDescription
        estado = Txt $ad.Status
        mac = Txt $ad.MacAddress
        velocidadeLink = Txt $ad.LinkSpeed
        tipoMidia = Txt $ad.MediaType
        tipoFisicoMidia = Txt $ad.PhysicalMediaType
        indiceInterface = Num $ad.ifIndex
        guidInterface = Txt $ad.InterfaceGuid
        driverVersao = Txt $ad.DriverVersionString
        driverData = DataCurta $ad.DriverDate
        driverFornecedor = Txt $ad.DriverProvider
        driverArquivo = Txt $ad.DriverFileName
        ipv4 = $ipv4
        ipv6 = $ipv6
        gatewayIpv4 = $gw4
        gatewayIpv6 = $gw6
        dns = $dns
        dhcp = $dhcp
        interfaceIp = if ($dhcpInterface.ContainsKey($chave)) {
          $dhcpInterface[$chave] } else { $null }
      }
    })
    $adaptadoresSecao = Nova-Secao ([ordered]@{
      adaptadores = $listaAdaptadores
      errosFontes = $errosRede
    })
  } catch { $adaptadoresSecao = SecaoErro $_ }

  # --- Wi-Fi via netsh (somente leitura; nunca pede a chave) ---
  $wifiSecao = $null
  try {
    $saidaNetsh = @(& netsh wlan show interfaces 2>$null)
    if ($LASTEXITCODE -ne 0 -or $saidaNetsh.Count -eq 0) {
      $wifiSecao = SecaoAusente `
        'netsh nao retornou interfaces Wi-Fi.'
    } else {
      # Rotulos em portugues e ingles (saida localizada do netsh).
      $rotulos = @{
        'nome' = 'nome'; 'name' = 'nome'
        'descricao' = 'descricao'; 'description' = 'descricao'
        'guid' = 'guid'
        'endereco fisico' = 'mac'; 'physical address' = 'mac'
        'estado' = 'estado'; 'state' = 'estado'
        'ssid' = 'ssid'; 'bssid' = 'bssid'
        'tipo de rede' = 'tipoRede'; 'network type' = 'tipoRede'
        'tipo de radio' = 'tipoRadio'; 'radio type' = 'tipoRadio'
        'autenticacao' = 'autenticacao'
        'authentication' = 'autenticacao'
        'cifra' = 'cifra'; 'cipher' = 'cifra'
        'canal' = 'canal'; 'channel' = 'canal'
        'taxa de recepcao (mbps)' = 'taxaRecepcaoMbps'
        'receive rate (mbps)' = 'taxaRecepcaoMbps'
        'taxa de transmissao (mbps)' = 'taxaTransmissaoMbps'
        'transmit rate (mbps)' = 'taxaTransmissaoMbps'
        'sinal' = 'sinalPct'; 'signal' = 'sinalPct'
        'perfil' = 'perfil'; 'profile' = 'perfil'
      }
      $interfaces = @()
      $atual = $null
      foreach ($linha in $saidaNetsh) {
        if ($linha -notmatch '^\s*([^:]+?)\s*:\s*(.*)$') { continue }
        $chaveBruta = $Matches[1].Trim().ToLower()
        # Remove acentos do rotulo para casar com o mapa ASCII.
        $normalizada = $chaveBruta.Normalize(
          [System.Text.NormalizationForm]::FormD)
        $chave = ($normalizada -replace '[\u0300-\u036f]', '')
        $valor = $Matches[2].Trim()
        if (-not $rotulos.ContainsKey($chave)) { continue }
        $campo = $rotulos[$chave]
        if ($campo -eq 'nome' -and $null -ne $atual -and
            $atual.Contains('nome')) {
          $interfaces += $atual
          $atual = $null
        }
        if ($null -eq $atual) { $atual = [ordered]@{} }
        if ($campo -in @('sinalPct', 'canal',
            'taxaRecepcaoMbps', 'taxaTransmissaoMbps')) {
          $atual[$campo] = NumTexto $valor
        } else {
          $atual[$campo] = Txt $valor
        }
      }
      if ($null -ne $atual -and $atual.Count -gt 0) {
        $interfaces += $atual
      }
      # Sem SSID/estado = nao ha interface Wi-Fi (mensagem do netsh).
      $validas = @($interfaces | Where-Object {
        $_.Contains('ssid') -or $_.Contains('estado') })
      if ($validas.Count -eq 0) {
        $wifiSecao = SecaoAusente `
          'Nenhuma interface Wi-Fi detectada pelo netsh.'
      } else {
        $wifiSecao = Nova-Secao ([ordered]@{
          fonte = 'netsh wlan show interfaces'
          interfaces = $validas
        })
      }
    }
  } catch { $wifiSecao = SecaoErro $_ }

  $secaoRede = [ordered]@{
    disponivel = [bool]$adaptadoresSecao.disponivel
    erro = $adaptadoresSecao.erro
    dados = [ordered]@{
      adaptadores = $adaptadoresSecao
      wifi = $wifiSecao
    }
  }
} catch { $secaoRede = SecaoErro $_ }

# ---------------- sensores ----------------
$secaoSensores = $null
try {
  # --- LibreHardwareMonitor / OpenHardwareMonitor via WMI ---
  $monitorHw = $null
  $errosMonitor = @()
  foreach ($ns in @('root\LibreHardwareMonitor',
      'root\OpenHardwareMonitor')) {
    try {
      $sensoresBrutos = @(Get-CimInstance -Namespace $ns `
        -ClassName 'Sensor' -ErrorAction Stop)
      if ($sensoresBrutos.Count -eq 0) {
        $errosMonitor += "${ns}: namespace sem sensores"
        continue
      }
      $hardware = @()
      try {
        $hardware = @(Get-CimInstance -Namespace $ns `
          -ClassName 'Hardware' -ErrorAction Stop |
          ForEach-Object {
            [ordered]@{
              nome = Txt $_.Name
              tipo = Txt $_.HardwareType
              identificador = Txt $_.Identifier
              pai = Txt $_.Parent
            }
          })
      } catch { }
      $limiteSensores = 1000
      $sensores = @($sensoresBrutos |
        Select-Object -First $limiteSensores | ForEach-Object {
          [ordered]@{
            nome = Txt $_.Name
            tipo = Txt $_.SensorType
            valor = if ($null -ne $_.Value) {
              [math]::Round([double]$_.Value, 3) } else { $null }
            minimo = if ($null -ne $_.Min) {
              [math]::Round([double]$_.Min, 3) } else { $null }
            maximo = if ($null -ne $_.Max) {
              [math]::Round([double]$_.Max, 3) } else { $null }
            identificador = Txt $_.Identifier
            pai = Txt $_.Parent
          }
        })
      $monitorHw = Nova-Secao ([ordered]@{
        fonte = $ns
        hardware = $hardware
        totalSensores = $sensoresBrutos.Count
        limite = $limiteSensores
        sensores = $sensores
        observacao = 'Requer LibreHardwareMonitor ou ' +
          'OpenHardwareMonitor aberto (WMI ativado).'
      })
      break
    } catch { $errosMonitor += "${ns}: $(MsgErro $_)" }
  }
  if ($null -eq $monitorHw) {
    $monitorHw = SecaoAusente ('LibreHardwareMonitor/' +
      'OpenHardwareMonitor nao detectado via WMI. ' +
      ($errosMonitor -join ' | '))
  }

  # --- nvidia-smi (consulta somente leitura) ---
  $nvidia = $null
  try {
    $caminhoSmi = $null
    $cmd = Get-Command 'nvidia-smi' -ErrorAction SilentlyContinue
    if ($cmd) { $caminhoSmi = $cmd.Source }
    if (-not $caminhoSmi) {
      foreach ($candidato in @(
          (Join-Path $env:SystemRoot 'System32\nvidia-smi.exe'),
          (Join-Path $env:ProgramFiles `
            'NVIDIA Corporation\NVSMI\nvidia-smi.exe'))) {
        if (Test-Path -LiteralPath $candidato) {
          $caminhoSmi = $candidato; break
        }
      }
    }
    if (-not $caminhoSmi) {
      $nvidia = SecaoAusente 'nvidia-smi nao encontrado.'
    } else {
      # Tenta com hotspot/memoria; driver antigo rejeita campo
      # desconhecido, entao repete so com os campos basicos.
      $conjuntos = @(
        [ordered]@{
          'name' = 'nome'; 'uuid' = 'uuid'
          'driver_version' = 'driverVersao'; 'pstate' = 'estadoEnergia'
          'temperature.gpu' = 'temperaturaC'
          'temperature.hotspot' = 'temperaturaHotspotC'
          'temperature.memory' = 'temperaturaMemoriaC'
          'power.draw' = 'potenciaW'; 'power.limit' = 'limitePotenciaW'
          'fan.speed' = 'ventoinhaPct'
          'clocks.current.graphics' = 'clockGraficoMHz'
          'clocks.current.sm' = 'clockSmMHz'
          'clocks.current.memory' = 'clockMemoriaMHz'
          'clocks.current.video' = 'clockVideoMHz'
          'clocks.max.graphics' = 'clockGraficoMaxMHz'
          'clocks.max.memory' = 'clockMemoriaMaxMHz'
          'utilization.gpu' = 'usoGpuPct'
          'utilization.memory' = 'usoMemoriaPct'
          'utilization.encoder' = 'usoCodificadorPct'
          'utilization.decoder' = 'usoDecodificadorPct'
          'memory.total' = 'memoriaTotalMiB'
          'memory.used' = 'memoriaUsadaMiB'
          'memory.free' = 'memoriaLivreMiB'
        },
        [ordered]@{
          'name' = 'nome'; 'uuid' = 'uuid'
          'driver_version' = 'driverVersao'; 'pstate' = 'estadoEnergia'
          'temperature.gpu' = 'temperaturaC'
          'power.draw' = 'potenciaW'; 'power.limit' = 'limitePotenciaW'
          'fan.speed' = 'ventoinhaPct'
          'clocks.current.graphics' = 'clockGraficoMHz'
          'clocks.current.memory' = 'clockMemoriaMHz'
          'clocks.max.graphics' = 'clockGraficoMaxMHz'
          'clocks.max.memory' = 'clockMemoriaMaxMHz'
          'utilization.gpu' = 'usoGpuPct'
          'utilization.memory' = 'usoMemoriaPct'
          'memory.total' = 'memoriaTotalMiB'
          'memory.used' = 'memoriaUsadaMiB'
          'memory.free' = 'memoriaLivreMiB'
        }
      )
      $gpusNvidia = $null
      $ultimoErroSmi = $null
      foreach ($campos in $conjuntos) {
        $consulta = '--query-gpu=' + (@($campos.Keys) -join ',')
        $linhas = @(& $caminhoSmi $consulta `
          '--format=csv,noheader,nounits' 2>$null)
        if ($LASTEXITCODE -eq 0 -and $linhas.Count -gt 0) {
          $cabecalhos = @($campos.Keys)
          $gpusNvidia = @($linhas | ConvertFrom-Csv `
            -Header $cabecalhos | ForEach-Object {
              $linha = $_
              $item = [ordered]@{}
              foreach ($campo in $cabecalhos) {
                $destino = $campos[$campo]
                $bruto = Prop $linha $campo
                if ($destino -in @('nome', 'uuid', 'driverVersao',
                    'estadoEnergia')) {
                  $item[$destino] = Txt $bruto
                } else {
                  $item[$destino] = NumTexto $bruto
                }
              }
              $item
            })
          break
        }
        $ultimoErroSmi = "nvidia-smi saiu com codigo $LASTEXITCODE"
      }
      if ($null -eq $gpusNvidia) {
        $nvidia = [ordered]@{
          disponivel = $false; erro = $ultimoErroSmi; dados = $null
        }
      } else {
        $nvidia = Nova-Secao ([ordered]@{
          fonte = $caminhoSmi
          gpus = $gpusNvidia
          observacao = 'Hotspot so aparece se o driver expuser ' +
            'temperature.hotspot; senao o campo nem vem.'
        })
      }
    }
  } catch { $nvidia = SecaoErro $_ }

  # --- zona termica ACPI (NAO e temperatura da CPU) ---
  $zonaTermica = $null
  try {
    $zonas = @(Get-CimInstance -Namespace 'root\wmi' `
      -ClassName 'MSAcpi_ThermalZoneTemperature' `
      -ErrorAction Stop | ForEach-Object {
        $temp = $null
        if ($_.CurrentTemperature -gt 0) {
          $t = [math]::Round($_.CurrentTemperature / 10 - 273.15, 1)
          if ($t -gt 0 -and $t -lt 130) { $temp = $t }
        }
        [ordered]@{
          instancia = Txt $_.InstanceName
          temperaturaC = $temp
          temperaturaCriticaC = if ($_.CriticalTripPoint -gt 0) {
            [math]::Round($_.CriticalTripPoint / 10 - 273.15, 1)
          } else { $null }
          ativo = BoolN $_.Active
        }
      })
    if ($zonas.Count -eq 0) {
      $zonaTermica = SecaoAusente 'Nenhuma zona termica ACPI exposta.'
    } else {
      $zonaTermica = Nova-Secao ([ordered]@{
        zonas = $zonas
        observacao = 'Zona termica ACPI do firmware/placa-mae; ' +
          'NAO e a temperatura direta do processador.'
      })
    }
  } catch { $zonaTermica = SecaoErro $_ }

  $algumSensor = $monitorHw.disponivel -or $nvidia.disponivel -or
    $zonaTermica.disponivel
  $secaoSensores = [ordered]@{
    disponivel = [bool]$algumSensor
    erro = $null
    dados = [ordered]@{
      monitorHardware = $monitorHw
      nvidiaSmi = $nvidia
      zonaTermicaAcpi = $zonaTermica
    }
  }
} catch { $secaoSensores = SecaoErro $_ }

# ---------------- saida: um unico JSON ----------------
$resultado = [ordered]@{
  coletadoEm = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  versaoColetor = '1.0.0'
  somenteLeitura = $true
  observacoes = @(
    'Coleta local somente leitura; nada sai da maquina.',
    'Serial, MAC, IP e UUID vao neste JSON apenas para exibicao local.',
    'Secao com disponivel=false traz erro ou observacao; ' +
      'valor ausente e null, nunca inventado.'
  )
  administrador = $secaoAdmin
  processador = $secaoCpu
  gpus = $secaoGpu
  memoria = $secaoMemoria
  discos = $secaoDiscos
  placaMaeEBios = $secaoPlaca
  bateria = $secaoBateria
  windows = $secaoWindows
  rede = $secaoRede
  sensores = $secaoSensores
}
$resultado | ConvertTo-Json -Depth 12 -Compress
