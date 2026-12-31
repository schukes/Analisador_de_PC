'use strict';
/* Base de teste do coletor de metricas (v2.0.9).
   v2.0.9 (so RAM; CPU da v2.0.7 aprovada e intocada): relato
   real na v2.0.8 - RAM 40% com o Gerenciador aberto, 47% ao
   fechar (~2,2 GB em 31,9 GB). A parcela que oscila e o cache
   modificado (paginas sujas aguardando escrita): nao e uso
   ativo, nao entra no disponivel, e "total - disponivel" o
   inclui inteiro. A tela passa a exibir o uso ativo (total -
   disponivel - modificado), declarado na fonte; o valor
   estilo Gerenciador continua no diagnostico. A consulta WMI
   de RAM do coletor cai de cada 2 s para cada 10 s, para a
   propria coleta pesar menos nas listas que mede.
   v2.0.8 (so RAM; CPU da v2.0.7 aprovada e intocada): print
   real com RAM 14,8 GB de 31,9 GB (46%), fonte "contador do
   Windows", contra 11,9 GB/37% do Gerenciador. Disponivel
   lido ~17,1 GB contra ~20,0 GB esperados: ~2,9 GB. Pela
   definicao AvailableMBytes = livre+zero+standby (modificado
   fora, reserva de hardware fora do total utilizavel), entao
   ou o valor entregue divergia das listas, ou os 2,9 GB sao
   o modificado (que fica em total-disponivel). A correcao
   soma as listas em bytes, tira a mediana de 5 da RAM e poe
   todos os crus no diagnostico; os modelos abaixo provam os
   dois cenarios e o numero 11,9 GB/37%.
   Defeito provado no PC real, versao a versao, sempre com o
   Gerenciador de Tarefas FECHADO e uso leve (~12-13%):
   - v2.0.6 (contadores brutos de ocio por nucleo, fonte declarada
     "tempo do processador"): nucleos 100/68/100/73/100/40/100/43/
     100/100/100/100. O tempo ocioso acumulado de nucleo
     estacionado/dormindo nao avanca como tempo real, entao
     100 x (1 - deltaOcioso/deltaCarimbo) subestima o ocio e crava
     o nucleo em 100%. Nenhuma fonte por nucleo derivada de ocio
     serve aqui.
   - E o botao "Copiar diagnostico" falhou ("Nao consegui copiar
     automaticamente"): navigator.clipboard com permissoes negadas.
   Correcao v2.0.7:
   - Total pela formula do Gerenciador atual: soma do tempo de CPU
     dos processos entre amostras / (tempo decorrido x logicos).
     Tempo de processo so avanca trabalhando: independe de nucleo
     acordado, estacionamento e frequencia.
   - Por nucleo: indisponivel declarado, sem numero falso.
   - Diagnostico visivel em caixa selecionavel + copiar pelo
     processo principal (clipboard do Electron), sem depender do
     navigator.clipboard da pagina.
   Este mock modela o nucleo estacionado (ocio que nao avanca),
   reproduz o cravamento da v2.0.6 e prova o total certo (12%,
   RAM 11,9 GB/37%) com a formula nova.
   Rodar: node testes/base-teste-coletor.js */
const assert = require('assert');
const { spawn } = require('child_process');
const { criarSuavizadorCpuWindows, criarCalculadorCpuBruta,
  criarCalculadorCpuProcessos, extrairRamBruta, calcularRamUsada,
  FONTE_CPU_PRINCIPAL } = require('../src/cpu-windows');
const { criarMediana } = require('../src/suavizacao');

const TOTAL_GB = 31.9;
const LOGICOS = 12;
const RAM_AVAIL_MB_37 = Math.round((TOTAL_GB - 11.9) * 1024); // 20480
// Print real da v2.0.6, Gerenciador fechado, uso leve:
const NUCLEOS_CRAVADOS = [100, 68, 100, 73, 100, 40, 100, 43, 100, 100, 100, 100];

/* Modelo do mundo v2.0.6: contador bruto de ocio por nucleo.
   Em 2 s reais, o ocio de cada nucleo avanca so (100 - cravado)%
   do carimbo - nucleo estacionado quase nao acumula ocio - e a
   formula antiga devolve exatamente os nucleos do print. */
function amostrasOcioEstacionado() {
  const janela = 20000000; // 2 s em unidades de 100 ns
  const base = { tipo: 'amostra-bruta',
    nucleosBrutos: NUCLEOS_CRAVADOS.map((_, n) => ({ n,
      ocioso: '90000000000', carimbo: '100000000000' })),
    memoriaDisponivelMB: RAM_AVAIL_MB_37,
    fonteRam: 'contador do Windows', consultaMs: 20 };
  const depois = { tipo: 'amostra-bruta',
    nucleosBrutos: NUCLEOS_CRAVADOS.map((uso, n) => ({ n,
      ocioso: String(90000000000 + (100 - uso) / 100 * janela),
      carimbo: String(100000000000 + janela) })),
    memoriaDisponivelMB: RAM_AVAIL_MB_37,
    fonteRam: 'contador do Windows', consultaMs: 20 };
  return [base, depois];
}

/* Modelo do mundo v2.0.7: processo filho faz o papel do
   powershell.exe com o coletor novo, emitindo as mesmas linhas
   JSON de scripts/cpu-coletor.ps1. Uso real de 12% em 12 logicos:
   a soma do tempo de CPU dos processos avanca
   0,12 x 12 x 2 s = 2,88 s por janela de 2 s. Nucleos dormindo
   nao entram na conta: processo parado nao acumula tempo. */
function mockColetorProcessos() {
  const codigo = `
    let soma = 123456.789;
    let instante = 1798732000000;
    const espera = (ms) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      console.log(JSON.stringify({ tipo: 'status', etapa: 'inicio',
        mensagem: 'coletor de metricas iniciado (soma dos processos)' }));
      for (let i = 0; i < 4; i++) {
        console.log(JSON.stringify({ tipo: 'status',
          etapa: 'consultando', mensagem: 'somando tempo de CPU dos processos' }));
        console.log(JSON.stringify({
          tipo: 'amostra-processos',
          somaCpuProcessosSegundos: soma.toFixed(3),
          instanteMs: instante,
          processadoresLogicos: ${LOGICOS},
          processosContados: 286, processosIgnorados: 2,
          memoriaDisponivelMB: ${RAM_AVAIL_MB_37},
          fonteRam: 'contador do Windows', consultaMs: 35,
        }));
        soma += 2.88; instante += 2000;
        await espera(30);
      }
    })();`;
  return spawn(process.execPath, ['-e', codigo],
    { stdio: ['ignore', 'pipe', 'pipe'] });
}

function lerColetorProcessos(filho) {
  return new Promise((resolve, reject) => {
    const calculador = criarCalculadorCpuProcessos();
    const suavizador = criarSuavizadorCpuWindows();
    let resto = ''; let ultima = null; let leituras = 0; let ram = null;
    filho.stdout.setEncoding('utf8');
    filho.stdout.on('data', (trecho) => {
      resto += trecho;
      let corte;
      while ((corte = resto.indexOf('\n')) >= 0) {
        const linha = resto.slice(0, corte).trim();
        resto = resto.slice(corte + 1);
        if (!linha) continue;
        const bruto = JSON.parse(linha);
        if (bruto.tipo === 'status') continue;
        ram = extrairRamBruta(bruto) || ram;
        const leitura = calculador.registrar(bruto);
        if (!leitura) continue; // primeira amostra: so base
        leituras++;
        const suave = suavizador.registrar(leitura);
        ultima = { ...suave, fonteCpu: leitura.fonteCpu,
          nucleosDisponiveis: leitura.nucleosDisponiveis,
          consultaMs: leitura.consultaMs, intervaloMs: leitura.intervaloMs,
          deltaCpuSegundos: leitura.deltaCpuSegundos,
          memoriaDisponivelBytes: leitura.memoriaDisponivelBytes };
      }
    });
    filho.on('error', reject);
    filho.on('exit', () => resolve({ ultima, leituras, ram }));
  });
}

function ramPct(bytes) {
  const usadaGB = (TOTAL_GB * 1073741824 - bytes) / 1073741824;
  return { usadaGB, pct: Math.round(100 * usadaGB / TOTAL_GB) };
}

const amostraProc = (soma, instanteMs, extra = {}) => ({
  tipo: 'amostra-processos',
  somaCpuProcessosSegundos: String(soma),
  instanteMs, processadoresLogicos: LOGICOS,
  processosContados: 286, processosIgnorados: 2,
  memoriaDisponivelMB: RAM_AVAIL_MB_37,
  fonteRam: 'contador do Windows', consultaMs: 35, ...extra,
});

(async () => {
  let passaram = 0;
  const confere = (nome, condicao) => {
    assert.ok(condicao, nome); passaram++; console.log('ok -', nome);
  };

  // 1) Defeito v2.0.6 reproduzido: ocio de nucleo estacionado
  //    nao avanca e os nucleos cravam como no print real.
  const calcOcio = criarCalculadorCpuBruta();
  const [ocioBase, ocioDepois] = amostrasOcioEstacionado();
  confere('amostra de ocio inicial so base', calcOcio.registrar(ocioBase) === null);
  const cravado = calcOcio.registrar(ocioDepois);
  confere('ocio estacionado reproduz os nucleos cravados do print',
    JSON.stringify(cravado.porNucleo) === JSON.stringify(NUCLEOS_CRAVADOS));
  confere('total derivado do ocio fica absurdo em uso leve (~85%)',
    cravado.media >= 80);

  // 2) Formula nova na base: 12%/37%, sem nucleo falso.
  const { ultima, leituras, ram } = await lerColetorProcessos(mockColetorProcessos());
  confere('primeira amostra de processos nao vira numero (so base)',
    leituras === 3);
  confere('total pela soma dos processos bate com o Gerenciador (12%)',
    ultima.media === 12);
  confere('por nucleo indisponivel declarado, sem 100% falso',
    ultima.porNucleo === null && ultima.nucleosDisponiveis === false);
  const r = ramPct(ultima.memoriaDisponivelBytes);
  confere('RAM bate com o Gerenciador (11,9 GB / 37%), sem salto',
    Math.abs(r.usadaGB - 11.9) < 0.15 && r.pct === 37);
  confere('RAM vale ja na primeira amostra', !!ram);
  confere('fonte principal declarada (soma dos processos)',
    ultima.fonteCpu === FONTE_CPU_PRINCIPAL);
  confere('janela de 2 s, delta de CPU de 2,88 s, consulta barata',
    ultima.intervaloMs === 2000 && ultima.deltaCpuSegundos === 2.88
    && ultima.consultaMs === 35);

  // 3) Janela curta acumula; soma que cai (processo pesado
  //    encerrou) volta a base sem inventar numero:
  const calc = criarCalculadorCpuProcessos();
  confere('amostra inicial so base',
    calc.registrar(amostraProc(1000, 0)) === null);
  confere('janela de 0,5 s nao mede',
    calc.registrar(amostraProc(1000.72, 500)) === null);
  const janelaCheia = calc.registrar(amostraProc(1002.88, 2000));
  confere('janela acumulada de 2 s mede 12%',
    janelaCheia && janelaCheia.media === 12 && janelaCheia.intervaloMs === 2000);
  confere('soma caiu (processo encerrou): volta a base',
    calc.registrar(amostraProc(900, 4000)) === null);
  const depois = calc.registrar(amostraProc(902.88, 6000));
  confere('depois da queda mede de novo (12%)', depois && depois.media === 12);

  // 4) Carga real sustentada aparece; entrada invalida nao inventa:
  const calcCarga = criarCalculadorCpuProcessos();
  calcCarga.registrar(amostraProc(0, 0));
  const carga = calcCarga.registrar(amostraProc(22.8, 2000)); // 95%
  confere('carga real de 95% continua 95%', carga && carga.media === 95);
  confere('entrada invalida retorna null',
    criarCalculadorCpuProcessos().registrar(null) === null
    && criarCalculadorCpuProcessos().registrar(
      amostraProc('x', 0)) === null
    && criarCalculadorCpuProcessos().registrar(
      amostraProc(10, 0, { processadoresLogicos: 0 })) === null);

  // 5) Suavizador aceita porNucleo null e mantem a mediana do total:
  const suav = criarSuavizadorCpuWindows();
  suav.registrar({ media: 12, porNucleo: null });
  const comPico = suav.registrar({ media: 90, porNucleo: null });
  const suave = suav.registrar({ media: 12, porNucleo: null });
  confere('mediana tira pico isolado mesmo sem nucleos',
    comPico.porNucleo === null && suave.media === 12);

  // 6) RAM v2.0.8 - modelo do print: AvailableMBytes entrega
  //    disponivel de ~17,1 GB (usado 14,8/46%), mas a soma das
  //    listas da mesma consulta e 20,0 GB. A soma manda.
  const GIB = 1073741824;
  const totalBytes = TOTAL_GB * GIB; // 31,9 utilizavel
  const amostraPrint = {
    tipo: 'amostra-processos',
    somaCpuProcessosSegundos: '1000.000', instanteMs: 0,
    processadoresLogicos: LOGICOS,
    processosContados: 286, processosIgnorados: 2,
    memoriaDisponivelMB: 17510, // ~17,1 GB: o numero do print
    ramAvailableMBytes: '17510',
    ramAvailableBytes: String(Math.round(17.1 * GIB)),
    ramLivreZeroBytes: String(Math.round(1.2 * GIB)),
    ramStandbyCoreBytes: String(Math.round(2.0 * GIB)),
    ramStandbyNormalBytes: String(Math.round(14.5 * GIB)),
    ramStandbyReserveBytes: String(Math.round(2.3 * GIB)),
    ramModificadoBytes: String(Math.round(0.4 * GIB)),
    ramTotalVisivelKB: String(Math.round(TOTAL_GB * 1024 * 1024)),
    ramInstaladaBytes: String(32 * GIB),
    fonteRam: 'contador do Windows', consultaMs: 35,
  };
  const usadaAntigaGB = TOTAL_GB - 17510 / 1024;
  confere('modelo reproduz o print pela fonte antiga (14,8 GB/46%)',
    Math.abs(usadaAntigaGB - 14.8) < 0.05
    && Math.round(100 * usadaAntigaGB / TOTAL_GB) === 46);
  const ramPrint = extrairRamBruta(amostraPrint);
  confere('soma das listas e 20,0 GB e diverge do Available em ~2,9 GB',
    Math.abs(ramPrint.diagnosticoRam.somaListasBytes / GIB - 20.0) < 0.01
    && Math.abs(ramPrint.diagnosticoRam
      .diferencaSomaMenosAvailableBytes / GIB - 2.9) < 0.05);
  const calcPrint = calcularRamUsada(totalBytes, ramPrint, 17.1 * GIB);
  confere('estilo Gerenciador (total-disponivel) segue 11,9 GB/37%',
    Math.abs(calcPrint.usadaComModificadoBytes / GIB - 11.9) < 0.05);
  confere('exibida exclui o modificado de 0,4 GB (11,5 GB/36%)',
    Math.abs(calcPrint.usadaBytes / GIB - 11.5) < 0.05
    && calcPrint.pct === 36 && calcPrint.usandoContador === true
    && Math.abs(calcPrint.modificadoBytes / GIB - 0.4) < 0.01);
  confere('fonte declarada e a soma das listas, sem o modificado',
    calcPrint.fonteRam
      === 'soma das listas do Windows (livre+zero+standby), sem o cache modificado');
  confere('modificado nao entra na soma nem no disponivel',
    Math.abs(ramPrint.memoriaDisponivelBytes / GIB - 20.0) < 0.01
    && Math.abs(ramPrint.diagnosticoRam.modificadoBytes / GIB - 0.4) < 0.01);
  confere('denominador e o utilizavel 31,9 (reserva ~0,1 fora do usado)',
    Math.abs(ramPrint.diagnosticoRam.totalVisivelBytes / GIB - 31.9) < 0.01
    && Math.abs(ramPrint.diagnosticoRam.instaladaBytes / GIB - 32) < 0.01
    && Math.abs(calcPrint.usadaBytes / GIB - (32 - 20.0)) > 0.05);

  // 7) Cenario alternativo distinguivel no diagnostico: soma
  //    bate com o Available (~17,1 GB) e quem vale ~2,9 GB e
  //    o modificado. O usado continua 14,8 e o diagnostico
  //    mostra o modificado - sem inventar correcao.
  const ramModificado = extrairRamBruta({
    ...amostraPrint,
    ramLivreZeroBytes: String(Math.round(0.5 * GIB)),
    ramStandbyCoreBytes: String(Math.round(1.0 * GIB)),
    ramStandbyNormalBytes: String(Math.round(13.0 * GIB)),
    ramStandbyReserveBytes: String(Math.round(2.6 * GIB)),
    ramModificadoBytes: String(Math.round(2.9 * GIB)),
  });
  const calcModificado = calcularRamUsada(totalBytes, ramModificado, 0);
  confere('se os 2,9 GB forem o modificado, o diagnostico prova',
    Math.abs(ramModificado.diagnosticoRam.somaListasBytes / GIB - 17.1) < 0.01
    && Math.abs(ramModificado.diagnosticoRam
      .diferencaSomaMenosAvailableBytes) < 0.05 * GIB
    && Math.abs(ramModificado.diagnosticoRam.modificadoBytes / GIB - 2.9) < 0.01
    && Math.abs(calcModificado.usadaComModificadoBytes / GIB - 14.8) < 0.05
    && Math.abs(calcModificado.usadaBytes / GIB - 11.9) < 0.05
    && calcModificado.pct === 37);

  // 8) Sem mediana: a reserva antiga nao segura o numero.
  //    Mediana de 5 (v2.0.7) com ticks de 1 s segurava 14,8 e
  //    depois 13,35 mesmo ja com o coletor certo; o calculo
  //    novo troca na primeira amostra do coletor.
  const medianaAntiga = criarMediana(5);
  const ticksAntigos = [14.8, 14.8, 11.9, 11.9, 11.9]
    .map((v) => medianaAntiga.registrar(v));
  confere('mediana antiga segurava valor velho/alto (14,8 e 13,35)',
    ticksAntigos[2] === 14.8 && Math.abs(ticksAntigos[3] - 13.35) < 0.01
    && ticksAntigos[4] === 11.9);
  const tickReserva = calcularRamUsada(totalBytes, null, 17.1 * GIB);
  const tickColetor = calcularRamUsada(totalBytes, ramPrint, 17.1 * GIB);
  confere('sem mediana, coletor certo vale ja no tick seguinte',
    Math.abs(tickReserva.usadaBytes / GIB - 14.8) < 0.05
    && tickReserva.usandoContador === false
    && Math.abs(tickColetor.usadaBytes / GIB - 11.5) < 0.05);

  // 9) Lista parcial nao soma (subestimaria o disponivel):
  //    cai para AvailableBytes; sem ele, AvailableMBytes.
  const ramParcial = extrairRamBruta({
    ...amostraPrint, ramStandbyReserveBytes: null,
    ramAvailableBytes: String(Math.round(20.0 * GIB)),
  });
  confere('lista parcial cai para AvailableBytes declarado',
    Math.abs(ramParcial.memoriaDisponivelBytes / GIB - 20.0) < 0.01
    && ramParcial.fonteRam === 'contador do Windows (AvailableBytes)'
    && ramParcial.diagnosticoRam.somaListasBytes === null);
  const ramSoMB = extrairRamBruta({ memoriaDisponivelMB: 20480 });
  confere('amostra antiga so com AvailableMBytes continua valendo',
    ramSoMB.memoriaDisponivelBytes === 20 * GIB
    && ramSoMB.fonteRam === 'contador do Windows (AvailableMBytes)');
  confere('disponivel maior que o total e descartado p/ reserva',
    calcularRamUsada(totalBytes,
      { memoriaDisponivelBytes: 40 * GIB, fonteRam: 'x' },
      20 * GIB).usandoContador === false);

  // 10) A amostra do print atravessa o calculador de CPU sem
  //     mexer na CPU aprovada e carrega o diagnostico de RAM:
  const calcCpuRam = criarCalculadorCpuProcessos();
  calcCpuRam.registrar({ ...amostraPrint,
    somaCpuProcessosSegundos: '1000.000', instanteMs: 0 });
  const leituraCpuRam = calcCpuRam.registrar({ ...amostraPrint,
    somaCpuProcessosSegundos: '1002.880', instanteMs: 2000 });
  confere('CPU aprovada intacta (12%) com RAM pela soma das listas',
    leituraCpuRam.media === 12
    && Math.abs(leituraCpuRam.memoriaDisponivelBytes / GIB - 20.0) < 0.01
    && leituraCpuRam.diagnosticoRam.modificadoBytes > 0);

  // 11) v2.0.9 - modelo do relato: 40% com o Gerenciador
  //     aberto, 47% ao fechar. Uso ativo constante de
  //     12,46 GB; o que muda e o modificado (0,3 -> 2,54 GB),
  //     que sai do disponivel (standby encolhe na mesma
  //     medida). Pela definicao antiga a tela saltava
  //     40% -> 47%; pela nova fica estavel nos dois estados,
  //     e o estilo Gerenciador continua no diagnostico.
  const amostraRam = (disponivelGB, modificadoGB) => extrairRamBruta({
    ...amostraPrint,
    ramAvailableMBytes: String(Math.round(disponivelGB * 1024)),
    ramAvailableBytes: String(Math.round(disponivelGB * GIB)),
    ramLivreZeroBytes: String(Math.round(0.6 * GIB)),
    ramStandbyCoreBytes: String(Math.round(1.5 * GIB)),
    ramStandbyNormalBytes:
      String(Math.round((disponivelGB - 0.6 - 1.5 - 1.0) * GIB)),
    ramStandbyReserveBytes: String(Math.round(1.0 * GIB)),
    ramModificadoBytes: String(Math.round(modificadoGB * GIB)),
  });
  const aberto = calcularRamUsada(totalBytes,
    amostraRam(19.14, 0.3), 0);
  const fechado = calcularRamUsada(totalBytes,
    amostraRam(16.9, 2.54), 0);
  confere('modelo reproduz o relato no estilo Gerenciador (40% -> 47%)',
    Math.round(100 * aberto.usadaComModificadoBytes / totalBytes) === 40
    && Math.round(100 * fechado.usadaComModificadoBytes / totalBytes) === 47);
  confere('exibida estavel aberta ou fechada (uso ativo, sem modificado)',
    aberto.pct === fechado.pct
    && Math.abs(aberto.usadaBytes / GIB - 12.46) < 0.05
    && Math.abs(fechado.usadaBytes / GIB - 12.46) < 0.05);
  confere('diagnostico guarda os dois numeros e o modificado excluido',
    Math.abs(fechado.modificadoBytes / GIB - 2.54) < 0.01
    && fechado.usadaComModificadoBytes > fechado.usadaBytes
    && /sem o cache modificado/.test(fechado.fonteRam));
  confere('modificado absurdo nao zera nem negativa a exibida',
    calcularRamUsada(totalBytes,
      { memoriaDisponivelBytes: 20 * GIB,
        modificadoBytes: 99 * GIB, fonteRam: 'x' }, 0).usadaBytes === 0);
  confere('amostra sem RAM (consulta a cada 10 s) nao apaga a leitura',
    extrairRamBruta({ tipo: 'amostra-processos',
      ramAvailableMBytes: null, ramLivreZeroBytes: null }) === null);

  console.log(passaram + ' testes da base do coletor passaram');
})().catch((e) => { console.error('FALHOU:', e.message); process.exit(1); });
