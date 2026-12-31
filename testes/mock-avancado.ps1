# Base de teste da coleta avancada: mocka os cmdlets CIM/WMI/Get-*
# com dados realistas de um PC real (Ryzen 5 5600G, RX 580,
# 2x16GB DDR4 3200 Kingston, SSD NVMe + HDDs, Windows 11 Pro),
# executa scripts/diagnostico-avancado.ps1 de verdade e confere que
# cada secao produz JSON valido e disponivel. ASCII puro.
# Rodar: pwsh -NoProfile -File testes/mock-avancado.ps1
$ErrorActionPreference = 'Stop'
$env:SystemRoot = '/tmp'
$env:ProgramFiles = '/tmp'

function Obj($props) { [pscustomobject]$props }

function Get-CimInstance {
  param([Parameter(Position = 0)][string]$ClassName,
        [string]$Namespace, [string[]]$Property)
  if ($env:MOCK_FALHAR -and $ClassName -eq $env:MOCK_FALHAR) { throw 'falha simulada' }
  switch ($ClassName) {
    'Win32_Processor' { Obj @{
      Name = 'AMD Ryzen 5 5600G with Radeon Graphics'
      Manufacturer = 'AuthenticAMD'; Description = 'AMD64 Family 25'
      Architecture = 9; NumberOfCores = 6; NumberOfEnabledCore = 6
      ThreadCount = 12; NumberOfLogicalProcessors = 12
      CurrentClockSpeed = 3901; MaxClockSpeed = 3901; ExtClock = 100
      L2CacheSize = 3072; L2CacheSpeed = 0; L3CacheSize = 16384
      L3CacheSpeed = 0; SocketDesignation = 'AM4'; Family = 25
      Revision = '20481'; Stepping = '0'; ProcessorId = '178BFBFF00A50F00'
      SerialNumber = $null; LoadPercentage = 12; CurrentVoltage = 140
      DataWidth = 64; AddressWidth = 48
      VirtualizationFirmwareEnabled = $false
      SecondLevelAddressTranslationExtensions = $true
      VMMonitorModeExtensions = $true; Status = 'OK'
      ConfigManagerErrorCode = 0 } }
    'Win32_VideoController' { @(
      (Obj @{ Name = 'AMD Radeon RX 580 2048SP'
        AdapterCompatibility = 'Advanced Micro Devices, Inc.'
        VideoProcessor = 'AMD Radeon Graphics Processor'
        AdapterDACType = 'Internal DAC(400MHz)'
        AdapterRAM = 4293918720; DriverVersion = '31.0.21921.1000'
        DriverDate = [datetime]'2024-06-01'; InfFilename = 'oem12.inf'
        InfSection = 'ati2mtag_R573'; InstalledDisplayDrivers = 'ati2dvag.dll'
        CurrentHorizontalResolution = 1920
        CurrentVerticalResolution = 1080; CurrentRefreshRate = 60
        MinRefreshRate = 30; MaxRefreshRate = 75
        CurrentBitsPerPixel = 32; VideoModeDescription = '1920 x 1080'
        PNPDeviceID = 'PCI\VEN_1002&DEV_6FDF'; Status = 'OK'
        ConfigManagerErrorCode = 0 }),
      (Obj @{ Name = 'AMD Radeon(TM) Graphics'
        AdapterCompatibility = 'Advanced Micro Devices, Inc.'
        VideoProcessor = 'AMD Radeon Graphics Processor'
        AdapterDACType = 'Internal DAC(400MHz)'
        AdapterRAM = 2147483648; DriverVersion = '31.0.21921.1000'
        DriverDate = [datetime]'2024-06-01'; InfFilename = 'oem12.inf'
        InfSection = 'ati2mtag_Cezanne'
        InstalledDisplayDrivers = 'ati2dvag.dll'
        CurrentHorizontalResolution = $null
        CurrentVerticalResolution = $null; CurrentRefreshRate = $null
        MinRefreshRate = $null; MaxRefreshRate = $null
        CurrentBitsPerPixel = $null; VideoModeDescription = $null
        PNPDeviceID = 'PCI\VEN_1002&DEV_1638'; Status = 'OK'
        ConfigManagerErrorCode = 0 })) }
    'Win32_PhysicalMemory' { @(
      (Obj @{ DeviceLocator = 'DIMM 1'; BankLabel = 'P0 CHANNEL A'
        Capacity = 17179869184; SMBIOSMemoryType = 26; FormFactor = 8
        Speed = 3200; ConfiguredClockSpeed = 3200
        Manufacturer = 'Kingston'; PartNumber = 'KF3200C16D4/16GX'
        SerialNumber = 'A1B2C3D4'; DataWidth = 64; TotalWidth = 64
        ConfiguredVoltage = 1200; MinVoltage = 1200; MaxVoltage = 1200
        InterleavePosition = 1; Tag = 'Physical Memory 0' }),
      (Obj @{ DeviceLocator = 'DIMM 1'; BankLabel = 'P0 CHANNEL B'
        Capacity = 17179869184; SMBIOSMemoryType = 26; FormFactor = 8
        Speed = 3200; ConfiguredClockSpeed = 3200
        Manufacturer = 'Kingston'; PartNumber = 'KF3200C16D4/16GX'
        SerialNumber = 'E5F6A7B8'; DataWidth = 64; TotalWidth = 64
        ConfiguredVoltage = 1200; MinVoltage = 1200; MaxVoltage = 1200
        InterleavePosition = 2; Tag = 'Physical Memory 1' })) }
    'Win32_PhysicalMemoryArray' { Obj @{
      MemoryDevices = 4; MaxCapacity = 134217728
      MemoryErrorCorrection = 3 } }
    'MSStorageDriver_FailurePredictStatus' { Obj @{
      InstanceName = 'SCSI\Disk&Ven_Seagate&Prod_ST1000DM010\4&1'
      PredictFailure = $false; Reason = 0 } }
    'MSStorageDriver_FailurePredictData' {
      $bytes = New-Object byte[] 362
      $bytes[0] = 16; $bytes[1] = 0
      # atributo 5 (realocados) bruto 0; 9 (horas) bruto 12345; 194 temp 38
      $regs = @(@(5, 100, 100, 0), @(9, 92, 92, 12345), @(194, 62, 55, 38))
      for ($i = 0; $i -lt $regs.Count; $i++) {
        $o = 2 + ($i * 12)
        $bytes[$o] = $regs[$i][0]; $bytes[$o + 3] = $regs[$i][1]
        $bytes[$o + 4] = $regs[$i][2]
        $bruto = [uint64]$regs[$i][3]
        for ($k = 0; $k -lt 6; $k++) {
          $bytes[$o + 5 + $k] = [byte](($bruto -shr (8 * $k)) -band 255)
        }
      }
      Obj @{ InstanceName = 'SCSI\Disk&Ven_Seagate&Prod_ST1000DM010\4&1'
             VendorSpecific = $bytes } }
    'MSStorageDriver_FailurePredictThresholds' {
      $bytes = New-Object byte[] 362
      $bytes[2] = 5; $bytes[3] = 10
      Obj @{ InstanceName = 'SCSI\Disk&Ven_Seagate&Prod_ST1000DM010\4&1'
             VendorSpecific = $bytes } }
    'Win32_BaseBoard' { Obj @{
      Manufacturer = 'ASUSTeK COMPUTER INC.'; Product = 'PRIME B550M-A'
      Version = 'Rev X.0x'; SerialNumber = 'MB123456'
      AssetTag = 'Default string'; ConfigOptions = @('Default string')
      Status = 'OK' } }
    'Win32_BIOS' { Obj @{
      Manufacturer = 'American Megatrends Inc.'
      SMBIOSBIOSVersion = '2803'; BIOSVersion = @('ALASKA - 1072009')
      ReleaseDate = [datetime]'2023-03-15'; SerialNumber = 'System Serial'
      SMBIOSMajorVersion = 3; SMBIOSMinorVersion = 3
      EmbeddedControllerMajorVersion = 255
      EmbeddedControllerMinorVersion = 255
      CurrentLanguage = 'en|US|iso8859-1'; Status = 'OK' } }
    'Win32_ComputerSystem' { Obj @{
      Manufacturer = 'System manufacturer'; Model = 'System Product Name'
      PCSystemType = 1; SystemFamily = $null; SystemSKUNumber = $null
      NumberOfProcessors = 1; NumberOfLogicalProcessors = 12
      HypervisorPresent = $false } }
    'Win32_ComputerSystemProduct' { Obj @{
      Name = 'System Product Name'; Version = 'System Version'
      IdentifyingNumber = 'System Serial Number'
      UUID = '12345678-1234-1234-1234-123456789ABC' } }
    'Win32_SystemEnclosure' { Obj @{
      Manufacturer = 'Default string'; Model = $null
      ChassisTypes = @(7); SerialNumber = 'Default string'
      AssetTagNumber = 'Default string'; Status = 'OK'
      AudibleAlarm = 2; VisibleAlarm = 2; SecurityStatus = 3 } }
    'Win32_Battery' { @() }
    'Win32_OperatingSystem' { Obj @{
      Caption = 'Microsoft Windows 11 Pro'; Version = '10.0.26100'
      BuildNumber = '26100'; OSArchitecture = '64 bits'; OSLanguage = 1046
      MUILanguages = @('pt-BR'); InstallDate = [datetime]'2025-01-10'
      LastBootUpTime = (Get-Date).AddHours(-9)
      WindowsDirectory = 'C:\Windows'; SystemDrive = 'C:'
      NumberOfProcesses = 285; NumberOfUsers = 1
      TotalVisibleMemorySize = 33488896; Status = 'OK' } }
    'Win32_PnPEntity' { @(
      (Obj @{ Name = 'Dispositivo Exemplo com Erro'; PNPClass = 'Unknown'
        Manufacturer = 'Exemplo'; ConfigManagerErrorCode = 28
        PNPDeviceID = 'PCI\VEN_9999'; Status = 'Error'
        DeviceID = 'PCI\VEN_9999\1' })) }
    'Win32_PnPSignedDriver' { @(
      (Obj @{ DeviceID = 'PCI\VEN_1002&DEV_6FDF\1'
        DeviceName = 'AMD Radeon RX 580 2048SP'
        DriverVersion = '31.0.21921.1000'
        DriverDate = [datetime]'2024-06-01'
        Manufacturer = 'Advanced Micro Devices, Inc.'
        InfName = 'oem12.inf'; IsSigned = $true
        DriverProviderName = 'Advanced Micro Devices, Inc.'
        DeviceClass = 'DISPLAY' })) }
    'Win32_NetworkAdapterConfiguration' { Obj @{
      IPEnabled = $true; InterfaceIndex = 12; DHCPEnabled = $true
      DHCPServer = '192.168.100.1'
      DHCPLeaseObtained = (Get-Date).AddHours(-5)
      DHCPLeaseExpires = (Get-Date).AddDays(1)
      DNSDomain = $null; DNSDomainSuffixSearchOrder = @() } }
    'Sensor' { @(
      (Obj @{ Name = 'CPU Package'; SensorType = 'Temperature'
        Value = 52.5; Min = 40.0; Max = 71.0
        Identifier = '/amdcpu/0/temperature/2'; Parent = '/amdcpu/0' }),
      (Obj @{ Name = 'GPU Core'; SensorType = 'Temperature'
        Value = 47.0; Min = 38.0; Max = 65.0
        Identifier = '/gpu-amd/0/temperature/0'; Parent = '/gpu-amd/0' }),
      (Obj @{ Name = 'Fan #1'; SensorType = 'Fan'; Value = 1150.0
        Min = 900.0; Max = 1400.0; Identifier = '/lpc/0/fan/0'
        Parent = '/lpc/0' })) }
    'Hardware' { @(
      (Obj @{ Name = 'AMD Ryzen 5 5600G'; HardwareType = 'Cpu'
        Identifier = '/amdcpu/0'; Parent = $null }),
      (Obj @{ Name = 'AMD Radeon RX 580'; HardwareType = 'GpuAmd'
        Identifier = '/gpu-amd/0'; Parent = $null })) }
    'MSAcpi_ThermalZoneTemperature' { Obj @{
      InstanceName = 'ACPI\ThermalZone\TZ00_0'
      CurrentTemperature = 3012; CriticalTripPoint = 3732
      Active = $true } }
    default { throw "Classe nao mockada: $ClassName" }
  }
}

function Get-ItemProperty {
  param([Parameter(Position = 0)][string]$Path)
  if ($Path -like '*CurrentVersion') {
    return Obj @{ EditionID = 'Professional'; DisplayVersion = '24H2'
                  UBR = 2605 }
  }
  Obj @{ DriverDesc = 'AMD Radeon RX 580 2048SP'
         'HardwareInformation.qwMemorySize' = 8589934592 }
}
function Get-PhysicalDisk { @(
  (Obj @{ FriendlyName = 'KINGSTON SNV2S1000G'; Model = 'KINGSTON SNV2S1000G'
    Manufacturer = 'Kingston'; SerialNumber = '50026B7'
    FirmwareVersion = 'SBM61.5'; MediaType = 'SSD'; BusType = 'NVMe'
    Size = 1000204886016; HealthStatus = 'Healthy'
    OperationalStatus = @('OK'); SpindleSpeed = 0
    LogicalSectorSize = 512; PhysicalSectorSize = 4096
    UniqueId = 'eui.0026B7' }),
  (Obj @{ FriendlyName = 'ST1000DM010-2EP102'; Model = 'ST1000DM010-2EP102'
    Manufacturer = 'Seagate'; SerialNumber = 'Z9A'
    FirmwareVersion = 'CC43'; MediaType = 'HDD'; BusType = 'SATA'
    Size = 1000204886016; HealthStatus = 'Healthy'
    OperationalStatus = @('OK'); SpindleSpeed = 7200
    LogicalSectorSize = 512; PhysicalSectorSize = 4096
    UniqueId = 'naa.5000C500' })) }
function Get-StorageReliabilityCounter {
  param($PhysicalDisk)
  Obj @{ Temperature = 41; TemperatureMax = 55; Wear = 8
    PowerOnHours = 5432; ReadErrorsCorrected = 0
    ReadErrorsUncorrected = 0; ReadErrorsTotal = 0
    WriteErrorsCorrected = 0; WriteErrorsUncorrected = 0
    WriteErrorsTotal = 0; ReadLatencyMax = 12; WriteLatencyMax = 30
    FlushLatencyMax = 5; StartStopCycleCount = 900
    LoadUnloadCycleCount = 1200 }
}
function Get-Disk { @(
  (Obj @{ Number = 0; FriendlyName = 'KINGSTON SNV2S1000G'
    SerialNumber = '50026B7'; BusType = 'NVMe'; PartitionStyle = 'GPT'
    Size = 1000204886016; HealthStatus = 'Healthy'
    OperationalStatus = 'Online'; IsReadOnly = $false; IsSystem = $true
    IsBoot = $true; NumberOfPartitions = 3; FirmwareVersion = 'SBM61.5'
    Path = '\\?\scsi#disk' })) }
function Get-HotFix { @(
  (Obj @{ HotFixID = 'KB5048667'; Description = 'Security Update'
    InstalledOn = [datetime]'2026-12-15' })) }
function Get-MpComputerStatus { Obj @{
  AntivirusEnabled = $true; AntispywareEnabled = $true
  AMServiceEnabled = $true; RealTimeProtectionEnabled = $true
  BehaviorMonitorEnabled = $true; IoavProtectionEnabled = $true
  NISEnabled = $true; OnAccessProtectionEnabled = $true
  IsTamperProtected = $true; AMRunningMode = 'Normal'
  DefenderSignaturesOutOfDate = $false
  AntivirusSignatureVersion = '1.421.0.0'
  AntivirusSignatureLastUpdated = (Get-Date).AddDays(-1)
  AntispywareSignatureVersion = '1.421.0.0'
  AntispywareSignatureLastUpdated = (Get-Date).AddDays(-1)
  QuickScanEndTime = (Get-Date).AddDays(-2)
  FullScanEndTime = (Get-Date).AddDays(-20) } }
function Get-Service { param([string]$Name)
  Obj @{ Status = 'Running'; StartType = 'Automatic' } }
function Get-NetFirewallProfile { @(
  (Obj @{ Name = 'Domain'; Enabled = $true
    DefaultInboundAction = 'Block'; DefaultOutboundAction = 'Allow'
    NotifyOnListen = $true; LogAllowed = $false; LogBlocked = $false }),
  (Obj @{ Name = 'Private'; Enabled = $true
    DefaultInboundAction = 'Block'; DefaultOutboundAction = 'Allow'
    NotifyOnListen = $true; LogAllowed = $false; LogBlocked = $false }),
  (Obj @{ Name = 'Public'; Enabled = $true
    DefaultInboundAction = 'Block'; DefaultOutboundAction = 'Allow'
    NotifyOnListen = $true; LogAllowed = $false; LogBlocked = $false })) }
function Get-WinEvent {
  param([int]$MaxEvents, [hashtable]$FilterHashtable)
  if ($FilterHashtable.Id -eq 1001) { return @() }
  @(Obj @{ TimeCreated = (Get-Date).AddDays(-1); LogName = 'System'
    LevelDisplayName = 'Erro'; Level = 2; Id = 10016
    ProviderName = 'Microsoft-Windows-DistributedCOM'
    Message = 'Evento de exemplo.' })
}
function Get-ChildItem {
  param([string]$LiteralPath, [string]$Filter)
  @()
}
function Get-NetAdapter { @(
  (Obj @{ Name = 'Ethernet'; InterfaceDescription = 'Realtek PCIe GbE'
    Status = 'Up'; MacAddress = 'AA-BB-CC-DD-EE-FF'; LinkSpeed = '1 Gbps'
    MediaType = '802.3'; PhysicalMediaType = '802.3'; ifIndex = 12
    InterfaceGuid = '{11111111-2222-3333-4444-555555555555}'
    DriverVersionString = '10.68.815.2023'
    DriverDate = [datetime]'2023-08-15'; DriverProvider = 'Realtek'
    DriverFileName = 'rt640x64.sys' })) }
function Get-NetIPAddress { @(
  (Obj @{ InterfaceIndex = 12; IPAddress = '192.168.100.50'
    PrefixLength = 24; AddressOrigin = 'Dhcp'; AddressState = 'Preferred'
    Type = 'Unicast'; AddressFamily = 'IPv4' }),
  (Obj @{ InterfaceIndex = 12; IPAddress = 'fe80::1'
    PrefixLength = 64; AddressOrigin = 'WellKnown'
    AddressState = 'Preferred'; Type = 'Unicast'
    AddressFamily = 'IPv6' })) }
function Get-NetRoute { @(
  (Obj @{ DestinationPrefix = '0.0.0.0/0'; InterfaceIndex = 12
    NextHop = '192.168.100.1'; RouteMetric = 25 })) }
function Get-DnsClientServerAddress { @(
  (Obj @{ InterfaceIndex = 12
    ServerAddresses = @('192.168.100.1', 'fe80::1') })) }
function Get-NetIPInterface { @(
  (Obj @{ InterfaceIndex = 12; AddressFamily = 'IPv4'; Dhcp = 'Enabled'
    InterfaceMetric = 25; ConnectionState = 'Connected'; NlMtu = 1500 })) }
function netsh {
  $global:LASTEXITCODE = 0
  @('There is 1 interface on the system:',
    '    Name                   : Wi-Fi',
    '    Description            : Adaptador Wi-Fi Exemplo',
    '    State                  : connected',
    '    SSID                   : RedeExemplo',
    '    Signal                 : 82%',
    '    Channel                : 6')
}

# ---------------- execucao + conferencias ----------------
$raiz = Split-Path -Parent $PSScriptRoot
$saida = & (Join-Path $raiz 'scripts/diagnostico-avancado.ps1')
$json = $saida | ConvertFrom-Json
$falhas = @()
function Confere($nome, $condicao) {
  if ($condicao) { Write-Host "ok - $nome" }
  else { $script:falhas += $nome; Write-Host "FALHOU - $nome" }
}
Confere 'JSON valido com secoes' ($null -ne $json.processador)
Confere 'processador disponivel' ($json.processador.disponivel -eq $true)
Confere 'CPU Ryzen 5600G' ($json.processador.dados.processadores[0].nome -match '5600G')
Confere 'GPUs disponiveis' ($json.gpus.disponivel -eq $true -and $json.gpus.dados.gpus.Count -eq 2)
Confere 'VRAM do registro 8GB' ($json.gpus.dados.gpus[0].vramGB -eq 8)
Confere 'driverData formatada' ($json.gpus.dados.gpus[0].driverData -eq '2024-06-01')
Confere 'memoria 2 modulos DDR4 3200' ($json.memoria.disponivel -and $json.memoria.dados.modulos.Count -eq 2 -and $json.memoria.dados.modulos[0].tipo -eq 'DDR4')
Confere 'slots 4/2 ocupados' ($json.memoria.dados.resumo.slotsTotal -eq 4 -and $json.memoria.dados.resumo.slotsLivres -eq 2)
Confere 'discos disponiveis' ($json.discos.disponivel -eq $true)
Confere 'confiabilidade SSD temp/desgaste' ($json.discos.dados.fisicos.dados[0].confiabilidade.dados.temperaturaC -eq 41)
Confere 'SMART atributos crus' ($json.discos.dados.smart.dados.atributosCrus[0].atributos.Count -ge 3)
Confere 'SMART horas ligado 12345' (($json.discos.dados.smart.dados.atributosCrus[0].atributos | Where-Object atributoId -eq 9).valorBruto -eq 12345)
Confere 'placa-mae/BIOS' ($json.placaMaeEBios.disponivel -and $json.placaMaeEBios.dados.bios.dataLancamento -eq '2023-03-15')
Confere 'bateria ausente declarada (desktop)' ($json.bateria.disponivel -eq $false -and $json.bateria.observacao)
Confere 'windows detalhado' ($json.windows.disponivel -and $json.windows.dados.sistema.dados.buildCompleta -eq '26100.2605')
Confere 'defender/firewall' ($json.windows.dados.defender.dados.antivirusAtivo -and $json.windows.dados.firewall.dados.perfis.Count -eq 3)
Confere 'eventos recentes' ($json.windows.dados.eventosRecentes.dados.retornados -eq 1)
Confere 'dispositivo com erro' ($json.windows.dados.dispositivosComErro.dados.dispositivos.Count -eq 1)
Confere 'rede adaptadores' ($json.rede.disponivel -and $json.rede.dados.adaptadores.dados.adaptadores[0].gatewayIpv4 -eq '192.168.100.1')
Confere 'rede driverData formatada' ($json.rede.dados.adaptadores.dados.adaptadores[0].driverData -eq '2023-08-15')
Confere 'wifi via netsh' ($json.rede.dados.wifi.dados.interfaces[0].ssid -eq 'RedeExemplo')
Confere 'sensores LHM' ($json.sensores.disponivel -and $json.sensores.dados.monitorHardware.dados.sensores.Count -eq 3)
Confere 'zona termica declarada' ($json.sensores.dados.zonaTermicaAcpi.dados.zonas[0].temperaturaC -ge 27.9 -and $json.sensores.dados.zonaTermicaAcpi.dados.zonas[0].temperaturaC -le 28.1)

if ($falhas.Count) {
  Write-Host "`n$($falhas.Count) falha(s): $($falhas -join '; ')"
  exit 1
}
Write-Host "`nTodas as secoes da coleta avancada passaram no mock."
