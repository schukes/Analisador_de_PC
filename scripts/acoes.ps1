# Acoes de midia disparadas pelo usuario no painel (v2.0.0):
# apenas voltar, play/pausa e avancar. A acao vem da variavel de
# ambiente ANALISADOR_ACAO (validada no app):
# midia-play|midia-proxima|midia-anterior
$Acao = $env:ANALISADOR_ACAO
if (-not $Acao) { throw 'Acao nao informada.' }
$ErrorActionPreference = 'Stop'

function Enviar-Tecla([byte]$codigo) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TeclaMidia {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  public static void Pressionar(byte codigo) {
    keybd_event(codigo, 0, 0, UIntPtr.Zero);
    keybd_event(codigo, 0, 2, UIntPtr.Zero);
  }
}
'@
  [TeclaMidia]::Pressionar($codigo)
}

switch ($Acao) {
  'midia-play'     { Enviar-Tecla 179 }
  'midia-proxima'  { Enviar-Tecla 176 }
  'midia-anterior' { Enviar-Tecla 177 }
  default { throw "Acao desconhecida: $Acao" }
}
