# Teste de conectividade SOMENTE LEITURA, disparado pelo usuario.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
function Testar-Alvo($nome, $alvo) {
  if (-not $alvo) { return [ordered]@{ nome=$nome; alvo=$null; ok=$false; latenciaMs=$null; perdaPct=$null; erro='alvo nao identificado' } }
  $respostas = @(Test-Connection -ComputerName $alvo -Count 4 -ErrorAction SilentlyContinue)
  if ($respostas.Count -eq 0) {
    return [ordered]@{ nome=$nome; alvo=[string]$alvo; ok=$false; latenciaMs=$null; perdaPct=100; erro='sem resposta' }
  }
  $tempos = @($respostas | ForEach-Object { [double]$_.ResponseTime })
  $media = [math]::Round(($tempos | Measure-Object -Average).Average, 1)
  [ordered]@{ nome=$nome; alvo=[string]$alvo; ok=$true; latenciaMs=$media;
    perdaPct=[math]::Round(100 * (4 - $respostas.Count) / 4, 0); erro=$null }
}
$cfg = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | Select-Object -First 1
$gateway = $null; $dns = $null
if ($cfg) {
  $gateway = $cfg.IPv4DefaultGateway.NextHop
  if ($cfg.DNSServer.ServerAddresses.Count) { $dns = $cfg.DNSServer.ServerAddresses[0] }
}
$resultado = [ordered]@{
  testadoEm = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  alvos = @(
    (Testar-Alvo 'Gateway (roteador)' $gateway),
    (Testar-Alvo 'Servidor DNS' $dns),
    (Testar-Alvo 'Internet (1.1.1.1)' '1.1.1.1')
  )
}
$resultado | ConvertTo-Json -Depth 5 -Compress
