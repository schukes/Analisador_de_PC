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
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/* Valida uma leitura vinda do coletor e escolhe a fonte.
   v2.0.5: o coletor manda os DOIS contadores na mesma amostra
   (tempo e utilidade). A fonte principal passou a ser o TEMPO do
   processador: no PC real (Ryzen 5 5600G, Windows 11 atual) a
   utilidade entregou 94% em uso leve com o Gerenciador marcando
   ~13% - a utilidade escala pela frequencia entregue e nao e mais
   o numero principal do Gerenciador. A utilidade fica registrada
   para diagnostico, nunca exibida como principal.
   Retorna { media, porNucleo, ... } ou null se nao prestar. */
function validarLeituraCpuWindows(bruto, nucleosEsperados) {
  if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return null;
  const tempo = Array.isArray(bruto.nucleosTempo) && bruto.nucleosTempo.length
    ? { total: bruto.totalTempo, nucleos: bruto.nucleosTempo,
        fonte: 'contadores do Windows (tempo do processador)' }
    : null;
  const utilidade = Array.isArray(bruto.nucleosUtilidade) && bruto.nucleosUtilidade.length
    ? { total: bruto.totalUtilidade, nucleos: bruto.nucleosUtilidade,
        fonte: 'contadores do Windows (utilidade, fonte alternativa)' }
    : null;
  // Formato antigo (ate a v2.0.4): total/nucleos ja escolhidos.
  const legado = !tempo && !utilidade
    && Array.isArray(bruto.nucleos) && bruto.nucleos.length
    ? { total: bruto.total, nucleos: bruto.nucleos,
        fonte: typeof bruto.fonteCpu === 'string' && bruto.fonteCpu
          ? bruto.fonteCpu.slice(0, 80) : null }
    : null;
  const escolhida = tempo || utilidade || legado;
  if (!escolhida) return null;
  // v2.0.4: contagem diferente da esperada NAO descarta a leitura
  // (descartar em silencio foi um dos suspeitos do defeito); quem
  // chama registra a divergencia no log de diagnostico.
  const porNucleo = escolhida.nucleos.map(limitarPct);
  if (porNucleo.some((v) => v === null)) return null;
  const ram = extrairRamBruta(bruto);
  const memoriaDisponivelBytes = ram ? ram.memoriaDisponivelBytes : null;
  let media = limitarPct(escolhida.total);
  if (media === null) {
    media = Math.round(porNucleo.reduce((s, v) => s + v, 0) / porNucleo.length);
  }
  const fonteRam = ram ? ram.fonteRam
    : (typeof bruto.fonteRam === 'string' && bruto.fonteRam
      ? bruto.fonteRam.slice(0, 80) : null);
  return {
    media, porNucleo, memoriaDisponivelBytes,
    modificadoBytes: ram ? ram.modificadoBytes : null,
    diagnosticoRam: ram ? ram.diagnosticoRam : null,
    fonteCpu: escolhida.fonte, fonteRam,
    utilidadeTotal: utilidade ? limitarPct(utilidade.total) : null,
    consultaMs: Number.isFinite(Number(bruto.consultaMs))
      ? Math.round(Number(bruto.consultaMs)) : null,
  };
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
      if (!leitura || !Number.isFinite(Number(leitura.media))) return null;
      const nucleos = Array.isArray(leitura.porNucleo) ? leitura.porNucleo : null;
      if (amostras.length && ((amostras[0].porNucleo === null) !== (nucleos === null)
        || (nucleos && amostras[0].porNucleo.length !== nucleos.length))) {
        amostras = [];
      }
      amostras.push({ media: leitura.media, porNucleo: nucleos });
      if (amostras.length > 3) amostras.shift();
      return {
        media: mediana(amostras.map((a) => a.media)),
        porNucleo: nucleos ? nucleos.map((_, i) =>
          mediana(amostras.map((a) => a.porNucleo[i]))) : null,
      };
    },
  };
}

/* v2.0.6: calculo a partir dos contadores BRUTOS do Windows
   (Win32_PerfRawData_PerfOS_Processor). PercentProcessorTime bruto
   e o tempo OCIOSO acumulado em unidades de 100 ns; o uso entre
   duas amostras e 100 x (1 - deltaOcioso / deltaCarimbo), a
   formula PERF_100NSEC_TIMER_INV documentada pela Microsoft.

   Por que abandonar a classe formatada: prints reais na v2.0.5
   mostraram 12%/RAM 37% com o Gerenciador aberto (igual a ele) e
   84%/RAM 44% 24 s depois com ele fechado, mesma fonte declarada.
   A consulta formatada e cara e o provedor calcula a taxa sobre a
   janela interna dele; consultando a cada 1 s, a propria coleta
   dominava a janela medida (a RAM saltar 2,2 GB junto confirma a
   contaminacao da amostra). A consulta bruta custa ~10x menos e
   a janela aqui e nossa: amostras a cada 2 s, janela minima de
   1,5 s, mediana de 3 por cima no programa. */
function numeroBruto(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/* v2.0.8: RAM pela SOMA DAS LISTAS, nao so pelo AvailableMBytes.
   Print real da v2.0.7 (CPU aprovada, 23%): RAM 14,8 GB de
   31,9 GB (46%), fonte "contador do Windows"; referencia com o
   Gerenciador aberto: 11,9 GB/37%. Diferenca de ~2,9 GB, ou seja
   disponivel lido de ~17,1 GB contra ~20,0 GB esperados.

   Definicao (Microsoft): AvailableBytes/AvailableMBytes e
   instantaneo (gauge, sem janela) e igual a soma de livre+zero
   com standby (cache): FreeAndZeroPageListBytes +
   StandbyCacheCoreBytes + StandbyCacheNormalPriorityBytes +
   StandbyCacheReserveBytes. O modificado (ModifiedPageListBytes,
   cache sujo esperando escrita) NAO entra no disponivel - ele
   fica dentro do "total - disponivel". Reserva de hardware
   tambem nao: o total utilizavel (ullTotalPhys/TotalVisible)
   ja vem sem ela.

   Como pela definicao AvailableMBytes deveria ser essa soma
   (truncada em MB), ler um numero 2,9 GB menor significa que,
   naquele PC/momento, o valor entregue nao batia com as listas
   - provedor WMI defasado ou uma parcela de standby fora da
   conta. A correcao le TODAS as parcelas na MESMA consulta e
   usa a soma em bytes como disponivel; AvailableBytes e
   AvailableMBytes ficam como reserva e, junto com o
   modificado, vao crus para o diagnostico visivel. Se a soma
   bater com o Available e o modificado for ~2,9 GB, o
   diagnostico prova isso na hora, sem chute.
   Lista parcial nunca e somada: faltando uma parcela, a soma
   subestimaria o disponivel, entao cai para AvailableBytes e
   depois AvailableMBytes, com a fonte declarada. */
function extrairRamBruta(bruto) {
  if (!bruto || typeof bruto !== 'object') return null;
  const mb = numeroBruto(
    bruto.ramAvailableMBytes ?? bruto.memoriaDisponivelMB);
  const availableBytes = numeroBruto(bruto.ramAvailableBytes);
  const livreZero = numeroBruto(bruto.ramLivreZeroBytes);
  const standbyCore = numeroBruto(bruto.ramStandbyCoreBytes);
  const standbyNormal = numeroBruto(bruto.ramStandbyNormalBytes);
  const standbyReserve = numeroBruto(bruto.ramStandbyReserveBytes);
  const modificado = numeroBruto(bruto.ramModificadoBytes);
  const totalVisivelKB = numeroBruto(bruto.ramTotalVisivelKB);
  const instaladaBytes = numeroBruto(bruto.ramInstaladaBytes);
  const listasCompletas = livreZero !== null && standbyCore !== null
    && standbyNormal !== null && standbyReserve !== null;
  const somaListasBytes = listasCompletas
    ? livreZero + standbyCore + standbyNormal + standbyReserve
    : null;
  let escolhidoBytes = null;
  let fonteRam = null;
  if (somaListasBytes !== null && somaListasBytes > 0) {
    escolhidoBytes = somaListasBytes;
    fonteRam = 'soma das listas do Windows (livre+zero+standby)';
  } else if (availableBytes !== null && availableBytes > 0) {
    escolhidoBytes = availableBytes;
    fonteRam = 'contador do Windows (AvailableBytes)';
  } else if (mb !== null && mb > 0) {
    escolhidoBytes = mb * 1048576;
    fonteRam = 'contador do Windows (AvailableMBytes)';
  } else {
    return null;
  }
  const availableReferenciaBytes = (availableBytes !== null && availableBytes > 0)
    ? availableBytes
    : (mb !== null && mb > 0 ? mb * 1048576 : null);
  return {
    memoriaDisponivelBytes: escolhidoBytes,
    modificadoBytes: modificado,
    fonteRam,
    diagnosticoRam: {
      availableMBytes: (mb !== null && mb > 0) ? mb : null,
      availableBytes: (availableBytes !== null && availableBytes > 0)
        ? availableBytes : null,
      somaListasBytes: (somaListasBytes !== null && somaListasBytes > 0)
        ? somaListasBytes : null,
      livreZeroBytes: livreZero,
      standbyCoreBytes: standbyCore,
      standbyNormalBytes: standbyNormal,
      standbyReserveBytes: standbyReserve,
      modificadoBytes: modificado,
      totalVisivelBytes: (totalVisivelKB !== null && totalVisivelKB > 0)
        ? totalVisivelKB * 1024 : null,
      instaladaBytes: (instaladaBytes !== null && instaladaBytes > 0)
        ? instaladaBytes : null,
      diferencaSomaMenosAvailableBytes:
        (somaListasBytes !== null && somaListasBytes > 0
          && availableReferenciaBytes !== null)
          ? somaListasBytes - availableReferenciaBytes : null,
      disponivelEscolhidoBytes: escolhidoBytes,
      fonteRam,
    },
  };
}

/* RAM exibida (v2.0.9): uso ATIVO, sem o cache modificado.
   Relato real na v2.0.8: Gerenciador aberto 40%, fechado 47%
   (~2,2 GB em 31,9 GB). A parcela que oscila assim e o
   modificado (ModifiedPageListBytes): paginas sujas fora dos
   conjuntos de trabalho, aguardando escrita no disco. Ele NAO
   e uso ativo de programa nenhum e NAO entra no disponivel
   (livre+zero+standby), entao "total - disponivel" (o "em uso"
   da aba Desempenho do Gerenciador) o inclui inteiro: quando a
   escrita atrasada acumula - inclusive com o efeito da propria
   coleta periodica tocando paginas - o numero sobe sem nenhum
   programa usar mais memoria; quando o Windows descarrega a
   lista, cai. E o segmento "Modificado" da barra de composicao
   do Monitor de Recursos, separado do "Em uso".
   Definicao da tela, declarada na fonte: usada = total -
   disponivel - modificado. O valor estilo Gerenciador
   (total - disponivel, com modificado) continua calculado e
   vai para o diagnostico, para conferir lado a lado.
   Sem mediana: vale a ultima amostra do coletor (a consulta
   de RAM do coletor passou a cada 10 s na v2.0.9, para a
   propria coleta pesar menos nas listas).
   totalBytes e o utilizavel (sem reserva de hardware).
   Disponivel maior que o total e leitura incoerente: descarta
   o coletor e usa a reserva declarada. */
function calcularRamUsada(totalBytes, ram, freememBytes) {
  const total = Number(totalBytes);
  if (!Number.isFinite(total) || total <= 0) return null;
  const doColetor = ram ? Number(ram.memoriaDisponivelBytes) : NaN;
  const reserva = Number(freememBytes);
  let disponivelBytes = null;
  let fonteRam = null;
  let usandoContador = false;
  if (Number.isFinite(doColetor) && doColetor > 0 && doColetor <= total) {
    disponivelBytes = doColetor;
    fonteRam = (ram && typeof ram.fonteRam === 'string' && ram.fonteRam)
      ? ram.fonteRam.slice(0, 80) : 'contador do Windows';
    usandoContador = true;
  } else if (Number.isFinite(reserva) && reserva >= 0 && reserva <= total) {
    disponivelBytes = reserva;
    fonteRam = 'medição aproximada (coletor indisponível)';
  } else {
    return null;
  }
  const naoDisponivelBytes = Math.max(0, total - disponivelBytes);
  // Modificado so e subtraido quando veio do coletor junto com o
  // disponivel; na reserva aproximada nao ha leitura dele.
  const modificadoBruto = (usandoContador && ram)
    ? Number(ram.modificadoBytes) : NaN;
  const modificadoBytes = (Number.isFinite(modificadoBruto)
    && modificadoBruto > 0)
    ? Math.min(modificadoBruto, naoDisponivelBytes) : 0;
  const usadaBytes = naoDisponivelBytes - modificadoBytes;
  if (usandoContador && modificadoBytes > 0) {
    fonteRam = (fonteRam + ', sem o cache modificado').slice(0, 110);
  }
  return {
    usadaBytes,
    // Estilo Gerenciador (aba Desempenho): total - disponivel,
    // com o modificado dentro. So para o diagnostico.
    usadaComModificadoBytes: naoDisponivelBytes,
    modificadoBytes,
    disponivelBytes,
    pct: Math.round(100 * usadaBytes / total),
    fonteRam,
    usandoContador,
  };
}

function criarCalculadorCpuBruta(opcoes = {}) {
  const janelaMinimaMs = Number.isFinite(Number(opcoes.janelaMinimaMs))
    && Number(opcoes.janelaMinimaMs) > 0 ? Number(opcoes.janelaMinimaMs) : 1500;
  let base = null; // { nucleos: [{n, ocioso, carimbo}] }

  function reiniciar() { base = null; }

  /* Recebe a amostra bruta do coletor. Retorna a leitura no mesmo
     formato de validarLeituraCpuWindows, ou null enquanto junta a
     janela minima (primeira amostra nunca vira numero). */
  function registrar(bruto) {
    if (!bruto || !Array.isArray(bruto.nucleosBrutos)
      || !bruto.nucleosBrutos.length) { reiniciar(); return null; }
    const nucleos = [];
    for (const item of bruto.nucleosBrutos) {
      if (!item || typeof item !== 'object') { reiniciar(); return null; }
      const n = numeroBruto(item.n);
      const ocioso = numeroBruto(item.ocioso);
      const carimbo = numeroBruto(item.carimbo);
      if (n === null || ocioso === null || carimbo === null) {
        reiniciar(); return null;
      }
      nucleos.push({ n, ocioso, carimbo });
    }
    nucleos.sort((a, b) => a.n - b.n);
    if (!base || base.length !== nucleos.length
      || nucleos.some((c, i) => c.n !== base[i].n
        || c.ocioso < base[i].ocioso || c.carimbo <= base[i].carimbo)) {
      // Primeira amostra, contagem mudou ou contador reiniciou:
      // guarda como base e espera a proxima, sem inventar numero.
      base = nucleos;
      return null;
    }
    const intervaloMs = (nucleos[0].carimbo - base[0].carimbo) / 10000;
    if (intervaloMs < janelaMinimaMs) return null; // acumula a janela
    const porNucleo = nucleos.map((c, i) => {
      const dCarimbo = c.carimbo - base[i].carimbo;
      const dOcioso = c.ocioso - base[i].ocioso;
      return limitarPct(100 * (1 - dOcioso / dCarimbo));
    });
    base = nucleos;
    if (porNucleo.some((v) => v === null)) return null;
    const ram = extrairRamBruta(bruto);
    return {
      media: Math.round(porNucleo.reduce((s, v) => s + v, 0) / porNucleo.length),
      porNucleo,
      memoriaDisponivelBytes: ram ? ram.memoriaDisponivelBytes : null,
      modificadoBytes: ram ? ram.modificadoBytes : null,
      diagnosticoRam: ram ? ram.diagnosticoRam : null,
      fonteCpu: 'contadores do Windows (tempo do processador)',
      fonteRam: ram ? ram.fonteRam : null,
      utilidadeTotal: null,
      consultaMs: Number.isFinite(Number(bruto.consultaMs))
        ? Math.round(Number(bruto.consultaMs)) : null,
      intervaloMs: Math.round(intervaloMs),
    };
  }

  return { registrar, reiniciar };
}


/* v2.0.7: total pela soma do tempo de CPU dos processos.
   Prints reais na v2.0.6 (fonte "tempo do processador", contadores
   brutos de ocio por nucleo): nucleos 100/68/100/73/100/40/100/43/
   100/100/100/100 em uso leve. O tempo ocioso acumulado de nucleo
   estacionado/dormindo nao avanca como tempo real, entao
   100 x (1 - deltaOcioso/deltaCarimbo) subestima o ocio e crava o
   nucleo em 100% - o mesmo defeito dos tempos brutos de os.cpus().
   Nenhuma fonte por nucleo derivada de ocio e confiavel aqui.

   A formula que o Gerenciador de Tarefas atual usa para o total:
     uso% = soma do tempo de CPU dos processos entre amostras
            / (tempo decorrido x processadores logicos) x 100
   Tempo de CPU de processo so avanca quando o processo trabalha:
   nao depende de nucleo acordado, de estacionamento nem de
   frequencia. A coleta (somar TotalProcessorTime dos processos,
   sem o processo Idle) e barata e o custo dela entra na soma como
   qualquer outro trabalho, diluido na janela de 2 s x 12 nucleos.
   Por nucleo nao ha fonte confiavel: porNucleo volta null e a tela
   declara indisponivel, em vez de mostrar 100% falso. */
const FONTE_CPU_PRINCIPAL = 'soma dos processos (fórmula do Gerenciador de Tarefas)';

function criarCalculadorCpuProcessos(opcoes = {}) {
  const janelaMinimaMs = Number.isFinite(Number(opcoes.janelaMinimaMs))
    && Number(opcoes.janelaMinimaMs) > 0 ? Number(opcoes.janelaMinimaMs) : 1500;
  let base = null; // { somaSegundos, instanteMs, logicos }

  function reiniciar() { base = null; }

  function registrar(bruto) {
    if (!bruto || typeof bruto !== 'object') { reiniciar(); return null; }
    const soma = numeroBruto(bruto.somaCpuProcessosSegundos);
    const instanteMs = numeroBruto(bruto.instanteMs);
    const logicos = numeroBruto(bruto.processadoresLogicos);
    if (soma === null || instanteMs === null || !logicos
      || !Number.isInteger(logicos)) { reiniciar(); return null; }
    if (!base || base.logicos !== logicos
      || instanteMs <= base.instanteMs || soma < base.somaSegundos) {
      // Primeira amostra, contagem mudou ou a soma caiu (processo
      // pesado encerrou e levou o tempo acumulado dele): guarda
      // como base e espera a proxima janela, sem inventar numero.
      base = { somaSegundos: soma, instanteMs, logicos };
      return null;
    }
    const intervaloMs = instanteMs - base.instanteMs;
    if (intervaloMs < janelaMinimaMs) return null; // acumula a janela
    const deltaCpuSegundos = soma - base.somaSegundos;
    base = { somaSegundos: soma, instanteMs, logicos };
    const media = limitarPct(
      100 * deltaCpuSegundos / ((intervaloMs / 1000) * logicos));
    if (media === null) return null;
    const ram = extrairRamBruta(bruto);
    const contados = numeroBruto(bruto.processosContados);
    const ignorados = numeroBruto(bruto.processosIgnorados);
    return {
      media,
      porNucleo: null,
      nucleosDisponiveis: false,
      memoriaDisponivelBytes: ram ? ram.memoriaDisponivelBytes : null,
      modificadoBytes: ram ? ram.modificadoBytes : null,
      diagnosticoRam: ram ? ram.diagnosticoRam : null,
      fonteCpu: FONTE_CPU_PRINCIPAL,
      fonteRam: ram ? ram.fonteRam : null,
      utilidadeTotal: null,
      consultaMs: Number.isFinite(Number(bruto.consultaMs))
        ? Math.round(Number(bruto.consultaMs)) : null,
      intervaloMs: Math.round(intervaloMs),
      deltaCpuSegundos: +deltaCpuSegundos.toFixed(3),
      processosContados: contados === null ? null : Math.round(contados),
      processosIgnorados: ignorados === null ? null : Math.round(ignorados),
      processadoresLogicos: logicos,
    };
  }

  return { registrar, reiniciar };
}

module.exports = {
  validarLeituraCpuWindows, criarSuavizadorCpuWindows, limitarPct,
  criarCalculadorCpuBruta, extrairRamBruta, calcularRamUsada,
  criarCalculadorCpuProcessos, FONTE_CPU_PRINCIPAL,
};
