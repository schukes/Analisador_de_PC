'use strict';
/* Uso do processador no Windows (v2.0.2).

   A v2.0.1 media pelos tempos brutos de os.cpus() (Node/libuv,
   NtQuerySystemInformation) divididos pelo tempo real. No PC real
   (Ryzen 5 5600G) isso continuou errado: Gerenciador de Tarefas
   fechado, uso leve real de ~28%, o programa mostrava total de 89%
   e nucleos 100/82/100/76/100/60/100/70/100/100/100/100. Os tempos
   brutos por nucleo logico distorcem com estacionamento de nucleos
   e frequencia variavel (turbo/estados de economia): o tempo
   "ocupado" contabilizado nao corresponde a fracao do tempo real
   que o Gerenciador mostra.

   A fonte nova e o contador de desempenho do proprio Windows,
   PercentProcessorUtility (Processor Information), o mesmo numero
   do Gerenciador de Tarefas: trabalho realizado em relacao a
   capacidade nominal, ja normalizado pela frequencia entregue e
   pelo estacionamento. Pode passar de 100 em turbo; o Gerenciador
   limita a exibicao em 100 e aqui tambem.

   A coleta e um processo PowerShell persistente
   (scripts/cpu-coletor.ps1) que le a classe WMI formatada
   Win32_PerfFormattedData_Counters_ProcessorInformation uma vez
   por segundo - nomes WMI nao dependem do idioma do Windows,
   diferente dos caminhos de contador do Get-Counter. Aqui ficam a
   validacao da leitura e a mediana de 3 amostras por nucleo, que
   tira o pico da propria coleta sem esconder carga de verdade. */

function limitarPct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/* Valida uma leitura { total, nucleos[] } vinda do coletor.
   Retorna { media, porNucleo } ou null se nao prestar. */
function validarLeituraCpuWindows(bruto, nucleosEsperados) {
  if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return null;
  if (!Array.isArray(bruto.nucleos) || !bruto.nucleos.length) return null;
  if (Number.isFinite(Number(nucleosEsperados)) && Number(nucleosEsperados) > 0
    && bruto.nucleos.length !== Number(nucleosEsperados)) return null;
  const porNucleo = bruto.nucleos.map(limitarPct);
  if (porNucleo.some((v) => v === null)) return null;
  const disponivelMB = Number(bruto.memoriaDisponivelMB);
  const memoriaDisponivelBytes = (Number.isFinite(disponivelMB) && disponivelMB > 0)
    ? disponivelMB * 1048576 : null;
  let media = limitarPct(bruto.total);
  if (media === null) {
    media = Math.round(porNucleo.reduce((s, v) => s + v, 0) / porNucleo.length);
  }
  return { media, porNucleo, memoriaDisponivelBytes };
}

function mediana(valores) {
  const ordenados = [...valores].sort((a, b) => a - b);
  const meio = Math.floor(ordenados.length / 2);
  return ordenados.length % 2
    ? ordenados[meio]
    : Math.round((ordenados[meio - 1] + ordenados[meio]) / 2);
}

/* Mediana de ate 3 amostras (total e cada nucleo): um pico isolado
   de 1 segundo - inclusive o da propria coleta - nao crava a tela;
   carga sustentada aparece em no maximo 2 amostras. */
function criarSuavizadorCpuWindows() {
  let amostras = [];
  return {
    reiniciar() { amostras = []; },
    registrar(leitura) {
      if (!leitura || !Array.isArray(leitura.porNucleo)) return null;
      if (amostras.length && amostras[0].porNucleo.length !== leitura.porNucleo.length) {
        amostras = [];
      }
      amostras.push(leitura);
      if (amostras.length > 3) amostras.shift();
      return {
        media: mediana(amostras.map((a) => a.media)),
        porNucleo: leitura.porNucleo.map((_, i) =>
          mediana(amostras.map((a) => a.porNucleo[i]))),
      };
    },
  };
}

module.exports = { validarLeituraCpuWindows, criarSuavizadorCpuWindows, limitarPct };
