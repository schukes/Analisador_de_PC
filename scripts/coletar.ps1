# Analisador de PC - coleta SOMENTE LEITURA via CIM/PowerShell.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
function Num($v) { if ($null -eq $v) { return $null } return [double]$v }
function Txt($v) { if ($null -eq $v) { return $null } $s = ([string]$v).Trim(); if ($s -eq '') { return $null } return $s }
$os  = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$cs  = Get-CimInstance Win32_ComputerSystem
$placa = Get-CimInstance Win32_BaseBoard | Select-Object -First 1
$bios  = Get-CimInstance Win32_BIOS | Select-Object -First 1
$tempCpu = $null
try {
  $zona = Get-CimInstance -Namespace 'root/wmi' -ClassName 'MSAcpi_ThermalZoneTemperature' -ErrorAction Stop |
          Select-Object -First 1
  if ($zona -and $zona.CurrentTemperature -gt 0) {
    $t = [math]::Round($zona.CurrentTemperature / 10 - 273.15, 1)
    if ($t -gt 0 -and $t -lt 130) { $tempCpu = $t }
  }
} catch { $tempCpu = $null }
function FormatoRam($codigo) {
  switch ([int]$codigo) {
    8 { 'DIMM' } 12 { 'SODIMM' } 13 { 'SRIMM' } 14 { 'SMD' }
    default { $null }
  }
}
$modulosRam = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object {
  [ordered]@{
    slot        = Txt $_.DeviceLocator
    banco       = Txt $_.BankLabel
    capacidadeGB = [math]::Round($_.Capacity / 1GB, 1)
    velocidadeMHz = Num $_.Speed
    velocidadeConfiguradaMHz = Num $_.ConfiguredClockSpeed
    fabricante  = Txt $_.Manufacturer
    modeloPeca  = Txt $_.PartNumber
    tipo        = Num $_.SMBIOSMemoryType
    tensaoV     = if ($_.ConfiguredVoltage) { [math]::Round($_.ConfiguredVoltage / 1000, 2) } else { $null }
    formato     = FormatoRam $_.FormFactor
  }
})
$slotsRam = $null
$arrayRam = Get-CimInstance Win32_PhysicalMemoryArray | Select-Object -First 1
if ($arrayRam) { $slotsRam = Num $arrayRam.MemoryDevices }
$vramRegistro = @{}
try {
  Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0*' |
    ForEach-Object {
      $qw = $_.'HardwareInformation.qwMemorySize'
      if ($_.DriverDesc -and $qw) { $vramRegistro[$_.DriverDesc] = [math]::Round($qw / 1GB, 1) }
    }
} catch { }
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
  $vram = $null
  if ($_.Name -and $vramRegistro.ContainsKey($_.Name)) { $vram = $vramRegistro[$_.Name] }
  elseif ($_.AdapterRAM -and $_.AdapterRAM -gt 0) { $vram = [math]::Round($_.AdapterRAM / 1GB, 1) }
  [ordered]@{
    nome = Txt $_.Name
    fabricante = Txt $_.AdapterCompatibility
    processadorVideo = Txt $_.VideoProcessor
    driver = Txt $_.DriverVersion
    dataDriver = if ($_.DriverDate) { $_.DriverDate.ToString('yyyy-MM-dd') } else { $null }
    vramGB = $vram
    resolucao = if ($_.CurrentHorizontalResolution) { "$($_.CurrentHorizontalResolution) x $($_.CurrentVerticalResolution) @ $($_.CurrentRefreshRate) Hz" } else { $null }
    bitsCor = Num $_.CurrentBitsPerPixel
    estado = Txt $_.Status
  }
})
$discosFisicos = @(Get-PhysicalDisk | ForEach-Object {
  [ordered]@{
    nome = Txt $_.FriendlyName
    modelo = Txt $_.Model
    fabricante = Txt $_.Manufacturer
    tipo = Txt $_.MediaType
    barramento = Txt $_.BusType
    tamanhoGB = [math]::Round($_.Size / 1GB)
    saude = Txt $_.HealthStatus
    statusOperacional = Txt ($_.OperationalStatus -join ', ')
    firmware = Txt $_.FirmwareVersion
    rotacaoRpm = if ($_.SpindleSpeed -and $_.SpindleSpeed -gt 0) { Num $_.SpindleSpeed } else { $null }
  }
})
# NAO coleta IP nem MAC (regra do programa).
$rede = @()
try {
  $rede = @(Get-NetAdapter -ErrorAction Stop | ForEach-Object {
    [ordered]@{
      nome = Txt $_.Name
      descricao = Txt $_.InterfaceDescription
      estado = Txt $_.Status
      velocidadeLink = Txt $_.LinkSpeed
      tipoMidia = Txt $_.MediaType
      driver = Txt $_.DriverVersionString
      dataDriver = if ($_.DriverDate) { ([datetime]$_.DriverDate).ToString('yyyy-MM-dd') } else { $null }
    }
  })
} catch { $rede = @() }
$audio = @(Get-CimInstance Win32_SoundDevice | ForEach-Object {
  [ordered]@{
    nome = Txt $_.Name
    fabricante = Txt $_.Manufacturer
    estado = Txt $_.Status
  }
})
$monitores = @(Get-CimInstance Win32_PnPEntity -Filter "PNPClass='Monitor'" | ForEach-Object {
  [ordered]@{
    nome = Txt $_.Name
    fabricante = Txt $_.Manufacturer
    estado = Txt $_.Status
  }
})
$dispositivosProblema = @(Get-CimInstance Win32_PnPEntity |
  Where-Object { $_.ConfigManagerErrorCode -and $_.ConfigManagerErrorCode -ne 0 -and $_.Name } |
  Select-Object -First 20 | ForEach-Object {
    [ordered]@{
      nome = Txt $_.Name
      codigoErro = Num $_.ConfigManagerErrorCode
    }
  })
$bateria = $null
$bat = Get-CimInstance Win32_Battery | Select-Object -First 1
if ($bat) {
  $estadoBat = switch ([int]$bat.BatteryStatus) {
    1 { 'Descarregando' } 2 { 'Na tomada (sem carregar)' } 3 { 'Carregada' }
    6 { 'Carregando' } 7 { 'Carregando (alta)' } 8 { 'Carregando (baixa)' }
    9 { 'Carregando (critica)' } default { $null }
  }
  $bateria = [ordered]@{
    nome = Txt $bat.Name
    cargaPct = Num $bat.EstimatedChargeRemaining
    estado = $estadoBat
    minutosRestantes = if ($bat.EstimatedRunTime -and $bat.EstimatedRunTime -lt 71582788) { Num $bat.EstimatedRunTime } else { $null }
  }
}
$unidades = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
  [ordered]@{
    letra = Txt $_.DeviceID
    rotulo = Txt $_.VolumeName
    sistemaArquivos = Txt $_.FileSystem
    totalGB = [math]::Round($_.Size / 1GB, 1)
    livreGB = [math]::Round($_.FreeSpace / 1GB, 1)
    totalBytes = [double]$_.Size
    livreBytes = [double]$_.FreeSpace
  }
})
$planoEnergia = $null
$linhaPlano = powercfg /getactivescheme
if ($linhaPlano -match '\(([^)]+)\)\s*$') { $planoEnergia = $Matches[1] }
$desativadosInicio = @{}
foreach ($chaveAprov in @(
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run',
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32',
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder',
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run',
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32',
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder')) {
  try {
    $props = Get-ItemProperty $chaveAprov -ErrorAction Stop
    $props.PSObject.Properties | ForEach-Object {
      if ($_.Value -is [byte[]] -and $_.Value.Length -gt 0 -and ($_.Value[0] -band 1)) {
        $desativadosInicio[$_.Name] = $true
      }
    }
  } catch { }
}
$inicializacao = @(Get-CimInstance Win32_StartupCommand |
  Where-Object { -not $desativadosInicio.ContainsKey($_.Name) } |
  Sort-Object Name | ForEach-Object {
  $local = [string]$_.Location
  $local = $local -replace 'S-1-5-[0-9-]+', 'usuario'
  [ordered]@{ nome = Txt $_.Name; local = Txt $local }
})
$processos = Get-Process
$topMemoria = @($processos | Group-Object ProcessName | ForEach-Object {
  [ordered]@{
    nome = $_.Name
    instancias = $_.Count
    memoriaMB = [math]::Round((($_.Group | Measure-Object WorkingSet64 -Sum).Sum) / 1MB)
  }
} | Sort-Object memoriaMB -Descending | Select-Object -First 15)
$topCpu = @($processos | Where-Object { $_.CPU } | Group-Object ProcessName | ForEach-Object {
  [ordered]@{
    nome = $_.Name
    instancias = $_.Count
    cpuSegundos = [math]::Round((($_.Group | Measure-Object CPU -Sum).Sum))
  }
} | Sort-Object cpuSegundos -Descending | Select-Object -First 15)
$servicosAuto = @(Get-Service | Where-Object { $_.StartType -eq 'Automatic' -and $_.Status -eq 'Running' } |
  Sort-Object DisplayName | ForEach-Object { Txt $_.DisplayName })
$chaves = @(
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
$programasBrutos = foreach ($chave in $chaves) {
  Get-ItemProperty $chave | Where-Object { $_.DisplayName } | ForEach-Object {
    [ordered]@{
      nome = Txt $_.DisplayName
      versao = Txt $_.DisplayVersion
      fabricante = Txt $_.Publisher
      dataInstalacao = if ($_.InstallDate -and $_.InstallDate -match '^(\d{4})(\d{2})(\d{2})$') { "$($Matches[1])-$($Matches[2])-$($Matches[3])" } else { $null }
      tamanhoMB = if ($_.EstimatedSize) { [math]::Round($_.EstimatedSize / 1024) } else { $null }
    }
  }
}
$vistosProgramas = @{}
$programas = @($programasBrutos | Where-Object {
  $chaveProg = "$($_.nome)|$($_.versao)"
  if ($vistosProgramas.ContainsKey($chaveProg)) { $false }
  else { $vistosProgramas[$chaveProg] = $true; $true }
} | Sort-Object nome)
$defender = $null
$def = Get-MpComputerStatus
if ($def) {
  $defender = [ordered]@{
    ativo = [bool]$def.AntivirusEnabled
    tempoReal = [bool]$def.RealTimeProtectionEnabled
    assinaturas = if ($def.AntivirusSignatureLastUpdated) { $def.AntivirusSignatureLastUpdated.ToString('yyyy-MM-dd HH:mm') } else { $null }
    ultimaVerificacaoRapida = if ($def.QuickScanEndTime) { $def.QuickScanEndTime.ToString('yyyy-MM-dd HH:mm') } else { $null }
    passivo = [bool]($def.AMRunningMode -and $def.AMRunningMode -ne 'Normal')
  }
}
$ultimaAtualizacao = $null
$hotfix = Get-HotFix | Sort-Object InstalledOn -Descending | Select-Object -First 1
if ($hotfix) {
  $ultimaAtualizacao = [ordered]@{
    codigo = Txt $hotfix.HotFixID
    data = if ($hotfix.InstalledOn) { ([datetime]$hotfix.InstalledOn).ToString('yyyy-MM-dd') } else { $null }
  }
}
$resultado = [ordered]@{
  coletadoEm = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  sistema = [ordered]@{
    windows = Txt $os.Caption
    versaoWindows = Txt (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').DisplayVersion
    build = Txt $os.BuildNumber
    arquitetura = Txt $os.OSArchitecture
    ultimoBoot = $os.LastBootUpTime.ToString('yyyy-MM-dd HH:mm:ss')
    planoEnergia = $planoEnergia
    fabricantePc = Txt $cs.Manufacturer
    modeloPc = Txt $cs.Model
    tipoPc = switch ([int]$cs.PCSystemType) {
      1 { 'Desktop' } 2 { 'Notebook' } 3 { 'Estacao de trabalho' }
      4 { 'Servidor' } 8 { 'Tablet' } default { $null }
    }
    placaMaeFabricante = if ($placa) { Txt $placa.Manufacturer } else { $null }
    placaMaeModelo = if ($placa) { Txt $placa.Product } else { $null }
    placaMaeVersao = if ($placa) { Txt $placa.Version } else { $null }
    biosFabricante = if ($bios) { Txt $bios.Manufacturer } else { $null }
    biosVersao = if ($bios) { Txt $bios.SMBIOSBIOSVersion } else { $null }
    biosData = if ($bios -and $bios.ReleaseDate) { $bios.ReleaseDate.ToString('yyyy-MM-dd') } else { $null }
    defender = $defender
    ultimaAtualizacao = $ultimaAtualizacao
  }
  processador = [ordered]@{
    nome = Txt $cpu.Name
    fabricante = Txt $cpu.Manufacturer
    nucleos = Num $cpu.NumberOfCores
    threads = Num $cpu.NumberOfLogicalProcessors
    clockAtualMHz = Num $cpu.CurrentClockSpeed
    clockMaxMHz = Num $cpu.MaxClockSpeed
    cacheL2KB = Num $cpu.L2CacheSize
    cacheL3KB = Num $cpu.L3CacheSize
    soquete = Txt $cpu.SocketDesignation
    arquitetura = switch ([int]$cpu.Architecture) {
      0 { 'x86' } 9 { 'x64' } 12 { 'ARM64' } default { $null }
    }
    virtualizacao = if ($null -ne $cpu.VirtualizationFirmwareEnabled) { [bool]$cpu.VirtualizationFirmwareEnabled } else { $null }
    temperaturaC = $tempCpu
  }
  memoria = [ordered]@{
    totalGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
    # Disponivel (livre+zero+standby), igual ao Gerenciador;
    # FreePhysicalMemory sozinho superestima o uso e gerava alerta falso.
    # v2.0.8: soma das listas cruas, a mesma fonte do painel ao
    # vivo; AvailableMBytes formatado e FreePhysicalMemory sao
    # so reserva se as listas nao vierem.
    livreGB = $(try {
      $propsMem = @('FreeAndZeroPageListBytes',
        'StandbyCacheCoreBytes', 'StandbyCacheNormalPriorityBytes',
        'StandbyCacheReserveBytes', 'AvailableMBytes')
      $memCrua = Get-CimInstance -ErrorAction Stop `
        -ClassName 'Win32_PerfRawData_PerfOS_Memory' `
        -Property $propsMem | Select-Object -First 1
      if ($memCrua -and $null -ne $memCrua.FreeAndZeroPageListBytes -and
          $null -ne $memCrua.StandbyCacheCoreBytes -and
          $null -ne $memCrua.StandbyCacheNormalPriorityBytes -and
          $null -ne $memCrua.StandbyCacheReserveBytes) {
        $somaListas = [double]$memCrua.FreeAndZeroPageListBytes +
          [double]$memCrua.StandbyCacheCoreBytes +
          [double]$memCrua.StandbyCacheNormalPriorityBytes +
          [double]$memCrua.StandbyCacheReserveBytes
        [math]::Round($somaListas / 1GB, 1)
      } elseif ($memCrua -and $null -ne $memCrua.AvailableMBytes) {
        [math]::Round($memCrua.AvailableMBytes / 1024, 1)
      } else { [math]::Round($os.FreePhysicalMemory / 1MB, 1) }
    } catch { [math]::Round($os.FreePhysicalMemory / 1MB, 1) })
    slots = $slotsRam
    modulos = $modulosRam
  }
  gpus = $gpus
  rede = $rede
  audio = $audio
  monitores = $monitores
  bateria = $bateria
  dispositivosProblema = $dispositivosProblema
  armazenamento = [ordered]@{
    discosFisicos = $discosFisicos
    unidades = $unidades
  }
  inicializacao = $inicializacao
  processos = [ordered]@{
    total = @($processos).Count
    topMemoria = $topMemoria
    topCpu = $topCpu
  }
  servicosAutomaticos = $servicosAuto
  programas = $programas
}
$resultado | ConvertTo-Json -Depth 6 -Compress
