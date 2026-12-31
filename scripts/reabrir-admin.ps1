# Reabre o Analisador como administrador. So roda por clique
# explicito do usuario na interface; nao altera configuracao.
$ErrorActionPreference = 'Stop'
$exe = $env:ANALISADOR_EXE
if (-not $exe -or -not (Test-Path -LiteralPath $exe)) { throw 'executavel nao encontrado' }
Start-Process -FilePath $exe -Verb RunAs | Out-Null
'ok'
