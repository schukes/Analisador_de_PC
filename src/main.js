'use strict';
const { app, BrowserWindow, ipcMain, dialog, Tray, Menu, nativeImage, session, screen, clipboard } = require('electron');
const { execFile, spawn } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { criarMedidorCpu } = require('./cpu-uso');
const { validarLeituraCpuWindows, criarSuavizadorCpuWindows,
  criarCalculadorCpuProcessos, extrairRamBruta, calcularRamUsada,
  FONTE_CPU_PRINCIPAL } = require('./cpu-windows');
const { criarMediana, criarMediaMovel } = require('./suavizacao');

let win = null;
let bandeja = null;
let saindo = false;
let timerMetricas = null;
let timerExtra = null;
const medidorCpu = criarMedidorCpu({ janelaMs: 3000 });
// Suavização das outras métricas ao vivo (v2.0.1): temperatura
// por mediana de poucas amostras; GPU por média móvel. Tira o tremido
// da amostragem sem mascarar mudança de verdade.
// v2.0.8: RAM saiu da mediana - ela misturava a reserva
// os.freemem() com o contador e segurava valor velho/alto; vale
// a última amostra do coletor, como no Gerenciador.
const gpuMediaMovel = criarMediaMovel(0.6);
const tempMediana = criarMediana(3);
let redeAnterior = null;
// v2.0.2: uso de CPU no Windows vem do contador PercentProcessorUtility
// (o mesmo do Gerenciador de Tarefas), lido por um PowerShell
// persistente. Os tempos brutos de os.cpus() distorciam com nucleo
// estacionado/turbo no Ryzen (89% mostrado em uso leve real de ~28%).
let coletorCpu = null;
let leituraCpuWindows = null; // { quando, media, porNucleo, fonteCpu, fonteRam }
let reiniciosColetorCpu = 0;
let ultimoErroColetor = null; // texto curto, sem dado pessoal
let arquivoColetorTemp = null;
let vigiaColetor = null;
let timerReinicioColetor = null;
let divergenciaNucleosRegistrada = false;

/* v2.0.4: log simples do coletor de metricas, para diagnosticar no
   PC real se a fonte principal nao rodar. Sem dado pessoal: so
   etapa, mensagem de erro limpa e fonte usada. Fica na pasta de
   dados do programa (userData) como diagnostico-metricas.log. */
let ultimoDiagnostico = { texto: '', quando: 0 };
function registrarDiagnostico(texto) {
  // Erro repetido a cada segundo nao inunda nem apaga o historico.
  const chave = String(texto).slice(0, 200);
  if (chave === ultimoDiagnostico.texto
      && Date.now() - ultimoDiagnostico.quando < 60000) return;
  ultimoDiagnostico = { texto: chave, quando: Date.now() };
  try {
    const destino = path.join(app.getPath('userData'), 'diagnostico-metricas.log');
    try {
      const st = fs.statSync(destino);
      if (st.size > 200 * 1024) fs.writeFileSync(destino, '', 'utf8');
    } catch {}
    const limpo = String(texto)
      .replace(/[A-Za-z]:\\[^\s'"]*/g, '[caminho]')
      .replace(/\s+/g, ' ').trim().slice(0, 400);
    fs.appendFileSync(destino,
      new Date().toISOString() + ' ' + limpo + '\n', 'utf8');
  } catch {}
}
const suavizadorCpu = criarSuavizadorCpuWindows();
// v2.0.7: total pela soma do tempo de CPU dos processos, formula
// do Gerenciador atual (ver cpu-windows.js). Por nucleo nao ha
// fonte confiavel: o contador de ocio de nucleo estacionado crava
// em 100%, entao a tela declara indisponivel.
const calculadorCpuProcessos = criarCalculadorCpuProcessos();
let memoriaContador = null; // { quando, bytes, fonteRam, diagnosticoRam }
let ultimaConsultaMs = null;
let ultimoIntervaloMs = null;
let ultimaAmostraProcessos = null; // delta/processos p/ diagnostico
let extraRodando = false;
let timerSalvarLimites = null;

/* ===== Configuração (validada, escrita atômica) ===== */
const arquivoConfig = () => path.join(app.getPath('userData'), 'config.json');
function lerConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(arquivoConfig(), 'utf8'));
    return (cfg && typeof cfg === 'object' && !Array.isArray(cfg)) ? cfg : {};
  } catch { return {}; }
}
function salvarConfig(cfg) {
  try {
    const destino = arquivoConfig();
    const temporario = destino + '.tmp';
    fs.writeFileSync(temporario, JSON.stringify(cfg, null, 2), 'utf8');
    fs.renameSync(temporario, destino);
  } catch {}
}
/* ===== PowerShell: script embutido no asar, executado codificado =====
   O powershell.exe externo não lê arquivos de dentro do app.asar, e
   desempacotar os .ps1 os deixaria graváveis ao lado do .exe. A primeira
   versão passava o script pela entrada padrão (-Command -), mas isso
   falhou no Windows real (v1.3.0, erro sem stderr para diagnosticar).
   Agora vai por -EncodedCommand (Base64 de UTF-16LE), caminho suportado
   pelo PowerShell 5.1. Se um script crescer além do limite da linha de
   comando do Windows (~32 mil caracteres), cai para arquivo temporário
   com nome aleatório na pasta temporária do usuário, apagado ao terminar. */
const cacheScripts = {};
function lerScript(nome) {
  if (!cacheScripts[nome]) {
    cacheScripts[nome] = fs.readFileSync(path.join(__dirname, '..', 'scripts', nome), 'utf8');
  }
  return cacheScripts[nome];
}
function codificarScript(conteudo) {
  return Buffer.from(conteudo, 'utf16le').toString('base64');
}
/* Trecho curto e limpo do erro, para a tela mostrar a causa de verdade
   (sem despejar caminhos nem dados do usuário). */
function detalheErro(erro, stderr) {
  const partes = [];
  if (erro && erro.killed) partes.push('tempo esgotado');
  else if (erro && typeof erro.code === 'number') partes.push('código ' + erro.code);
  else if (erro && erro.code) partes.push(String(erro.code));
  const texto = String(stderr || '')
    .replace(/[A-Za-z]:\\[^\s'"]*/g, '[caminho]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
  if (texto) partes.push(texto);
  return partes.length ? ' (' + partes.join(': ') + ')' : '';
}
function executarPowerShell(nome, opcoes = {}) {
  return new Promise((resolve) => {
    let conteudo;
    try { conteudo = lerScript(nome); }
    catch (e) { return resolve({ erro: e, stderr: '' }); }
    const codificado = codificarScript(conteudo);
    let arquivoTemp = null;
    let argumentos;
    if (codificado.length <= 30000) {
      argumentos = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-EncodedCommand', codificado];
    } else {
      try {
        arquivoTemp = path.join(os.tmpdir(),
          'analisador-' + crypto.randomBytes(12).toString('hex') + '.ps1');
        fs.writeFileSync(arquivoTemp, conteudo, 'utf8');
      } catch (e) { return resolve({ erro: e, stderr: '' }); }
      argumentos = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', arquivoTemp];
    }
    execFile(path.join(process.env.SystemRoot || 'C:\\Windows',
        'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), argumentos,
      {
        timeout: opcoes.timeout || 30000,
        maxBuffer: opcoes.maxBuffer || 4 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
        env: { ...process.env, ...(opcoes.env || {}) },
      },
      (erro, stdout, stderr) => {
        if (arquivoTemp) { try { fs.unlinkSync(arquivoTemp); } catch {} }
        resolve({ erro, stdout: stdout || '', stderr: stderr || '' });
      });
  });
}

/* ===== Métricas ao vivo ===== */
function usoCpu() {
  // Fonte principal no Windows: contador do Gerenciador de Tarefas,
  // se a leitura estiver fresca (coletor a cada ~1 s).
  if (leituraCpuWindows && Date.now() - leituraCpuWindows.quando <= 15000) {
    return { media: leituraCpuWindows.media,
      porNucleo: Array.isArray(leituraCpuWindows.porNucleo)
        ? leituraCpuWindows.porNucleo : null };
  }
  // Reserva (fora do Windows ou coletor indisponivel): tempos de
  // os.cpus() pelo tempo real decorrido numa janela de ~3 s.
  const medido = medidorCpu.registrar(os.cpus(), Date.now());
  if (medido) return medido;
  const quantos = os.cpus().length;
  return { media: 0, porNucleo: Array.from({ length: quantos }, () => 0) };
}

function iniciarColetorCpu() {
  if (process.platform !== 'win32' || coletorCpu || saindo) return;
  let conteudo;
  try { conteudo = lerScript('cpu-coletor.ps1'); }
  catch (e) {
    ultimoErroColetor = 'não consegui ler o script do coletor';
    registrarDiagnostico('erro etapa=script mensagem=' + (e && e.message));
    return;
  }
  /* v2.0.4: script gravado em arquivo temporario e executado com
     -File (o powershell.exe nao le de dentro do app.asar; o caminho
     codificado anterior nao deixava rastro quando falhava). O
     arquivo fica enquanto o coletor roda e e apagado ao parar. */
  try {
    arquivoColetorTemp = path.join(os.tmpdir(),
      'analisador-coletor-' + crypto.randomBytes(12).toString('hex') + '.ps1');
    fs.writeFileSync(arquivoColetorTemp, conteudo, 'utf8');
  } catch (e) {
    ultimoErroColetor = 'não consegui gravar o script do coletor';
    registrarDiagnostico('erro etapa=arquivo-temporario mensagem=' + (e && e.message));
    arquivoColetorTemp = null;
    return;
  }
  let filho;
  try {
    filho = spawn(path.join(process.env.SystemRoot || 'C:\\Windows',
        'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', arquivoColetorTemp],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    ultimoErroColetor = 'não consegui iniciar o coletor';
    registrarDiagnostico('erro etapa=spawn mensagem=' + (e && e.message));
    return;
  }
  coletorCpu = filho;
  registrarDiagnostico('coletor iniciado (tentativa ' + (reiniciosColetorCpu + 1) + ')');
  let resto = '';
  let ultimaAmostra = Date.now();
  let ultimoSinal = Date.now();
  const inicioColetor = Date.now();
  let primeiraAmostraRegistrada = false;
  filho.stdout.setEncoding('utf8');
  filho.stdout.on('data', (trecho) => {
    resto += trecho;
    let corte;
    while ((corte = resto.indexOf('\n')) >= 0) {
      const linha = resto.slice(0, corte).trim();
      resto = resto.slice(corte + 1);
      if (!linha) continue;
      let bruto;
      try { bruto = JSON.parse(linha); }
      catch { registrarDiagnostico('linha nao-JSON do coletor: ' + linha); continue; }
      if (bruto && bruto.tipo === 'erro') {
        ultimoErroColetor = String(bruto.etapa || 'coletor') + ': '
          + String(bruto.mensagem || 'erro desconhecido');
        registrarDiagnostico('erro etapa=' + bruto.etapa
          + ' mensagem=' + bruto.mensagem);
        continue;
      }
      if (bruto && bruto.tipo === 'status') {
        ultimoSinal = Date.now();
        if (bruto.etapa === 'inicio') {
          registrarDiagnostico('status etapa=inicio mensagem=' + bruto.mensagem);
        }
        continue;
      }
      let leitura;
      if (bruto && bruto.tipo === 'amostra-processos') {
        // RAM vale ja na primeira amostra; CPU so com a janela cheia.
        const ram = extrairRamBruta(bruto);
        if (ram) {
          memoriaContador = { quando: Date.now(),
            bytes: ram.memoriaDisponivelBytes,
            modificadoBytes: ram.modificadoBytes,
            fonteRam: ram.fonteRam,
            diagnosticoRam: ram.diagnosticoRam };
        }
        if (Number.isFinite(Number(bruto.consultaMs))) {
          ultimaConsultaMs = Math.round(Number(bruto.consultaMs));
        }
        leitura = calculadorCpuProcessos.registrar(bruto);
        if (!leitura) { ultimoSinal = Date.now(); continue; }
        ultimoIntervaloMs = leitura.intervaloMs;
        ultimaAmostraProcessos = {
          deltaCpuSegundos: leitura.deltaCpuSegundos,
          processosContados: leitura.processosContados,
          processosIgnorados: leitura.processosIgnorados,
          processadoresLogicos: leitura.processadoresLogicos,
        };
      } else {
        leitura = validarLeituraCpuWindows(bruto, os.cpus().length);
      }
      if (!leitura) {
        registrarDiagnostico('amostra invalida descartada: ' + linha);
        continue;
      }
      if (Array.isArray(leitura.porNucleo)
          && leitura.porNucleo.length !== os.cpus().length
          && !divergenciaNucleosRegistrada) {
        divergenciaNucleosRegistrada = true;
        registrarDiagnostico('nucleos do coletor=' + leitura.porNucleo.length
          + ' nucleos do sistema=' + os.cpus().length);
      }
      const suave = suavizadorCpu.registrar(leitura);
      if (suave) {
        leituraCpuWindows = {
          quando: Date.now(), ...suave,
          memoriaDisponivelBytes: leitura.memoriaDisponivelBytes,
          modificadoBytes: leitura.modificadoBytes,
          diagnosticoRam: leitura.diagnosticoRam || null,
          fonteCpu: leitura.fonteCpu, fonteRam: leitura.fonteRam,
          nucleosDisponiveis: leitura.nucleosDisponiveis !== false
            && Array.isArray(leitura.porNucleo),
        };
        ultimaAmostra = Date.now();
        ultimoSinal = Date.now();
        if (!primeiraAmostraRegistrada) {
          primeiraAmostraRegistrada = true;
          registrarDiagnostico('primeira amostra fonte=' + leitura.fonteCpu
            + ' tempo=' + leitura.media + '% utilidade='
            + (leitura.utilidadeTotal === null ? 'sem' : leitura.utilidadeTotal + '%')
            + ' consultaMs=' + (leitura.consultaMs === null ? 'sem' : leitura.consultaMs));
        }
        if (leitura.memoriaDisponivelBytes && leitura.fonteCpu === FONTE_CPU_PRINCIPAL) {
          ultimoErroColetor = null;
        }
      }
      reiniciosColetorCpu = 0;
    }
    if (resto.length > 65536) resto = '';
  });
  filho.stderr.setEncoding('utf8');
  filho.stderr.on('data', (trecho) => {
    registrarDiagnostico('stderr do coletor: ' + trecho);
  });
  /* Vigia: sem amostra valida por 20 s, mata e reinicia registrando. */
  vigiaColetor = setInterval(() => {
    if (coletorCpu !== filho) { clearInterval(vigiaColetor); return; }
    // A primeira consulta formatada pode demorar muito num Windows
    // com muitos provedores de contador; nao matar o coletor antes
    // de 120 s sem sinal nenhum. Depois que amostras fluem, 25 s
    // sem amostra valida reinicia.
    const semSinal = Date.now() - ultimoSinal > 120000;
    const semAmostra = primeiraAmostraRegistrada
      && Date.now() - ultimaAmostra > 25000;
    if (semSinal || semAmostra) {
      ultimoErroColetor = 'coletor sem amostra válida há muito tempo';
      registrarDiagnostico('vigia: reiniciando (semSinal=' + semSinal
        + ' semAmostra=' + semAmostra + ' idadeMs='
        + (Date.now() - inicioColetor) + ')');
      try { filho.kill(); } catch {}
    }
  }, 5000);
  filho.on('error', (e) => {
    ultimoErroColetor = 'erro ao executar o coletor';
    registrarDiagnostico('erro etapa=processo mensagem=' + (e && e.message));
  });
  filho.on('exit', (codigo) => {
    if (vigiaColetor) { clearInterval(vigiaColetor); vigiaColetor = null; }
    if (arquivoColetorTemp) {
      try { fs.unlinkSync(arquivoColetorTemp); } catch {}
      arquivoColetorTemp = null;
    }
    if (coletorCpu === filho) coletorCpu = null;
    leituraCpuWindows = null;
    suavizadorCpu.reiniciar(); calculadorCpuProcessos.reiniciar();
    registrarDiagnostico('coletor encerrou codigo=' + codigo);
    if (!saindo && reiniciosColetorCpu < 10) {
      reiniciosColetorCpu += 1;
      timerReinicioColetor = setTimeout(iniciarColetorCpu, Math.min(30000, 3000 * reiniciosColetorCpu));
    } else if (!saindo) {
      ultimoErroColetor = ultimoErroColetor
        || 'coletor não vingou após várias tentativas';
    }
  });
}

function pararColetorCpu() {
  if (timerReinicioColetor) { clearTimeout(timerReinicioColetor); timerReinicioColetor = null; }
  if (vigiaColetor) { clearInterval(vigiaColetor); vigiaColetor = null; }
  if (arquivoColetorTemp) {
    try { fs.unlinkSync(arquivoColetorTemp); } catch {}
    arquivoColetorTemp = null;
  }
  if (coletorCpu) {
    const filho = coletorCpu;
    coletorCpu = null;
    try { filho.kill(); } catch {}
  }
  leituraCpuWindows = null;
  calculadorCpuProcessos.reiniciar();
}

function metricas() {
  const total = os.totalmem();
  // total = utilizavel (ullTotalPhys): ja vem sem a reserva de
  // hardware, entao a reserva nao entra no usado. No PC real,
  // 31,9 GB de 32 GB instalados (reserva ~0,1 GB).
  // v2.0.8: disponivel pela soma das listas do Windows
  // (livre+zero+standby, em bytes) da ultima amostra do
  // coletor, SEM mediana (ver cpu-windows.js). Reserva, so se
  // o coletor nao estiver fresco: os.freemem() (ullAvailPhys),
  // declarada como aproximada.
  // v2.0.9: a consulta de RAM do coletor e a cada 10 s, entao
  // o frescor aceito e 25 s (duas consultas perdidas ainda
  // valem; depois disso cai para a reserva declarada).
  const ramFresca = (memoriaContador
    && Date.now() - memoriaContador.quando <= 25000)
    ? memoriaContador : null;
  const ramDaLeitura = (!ramFresca && leituraCpuWindows
    && Date.now() - leituraCpuWindows.quando <= 15000
    && leituraCpuWindows.memoriaDisponivelBytes)
    ? { bytes: leituraCpuWindows.memoriaDisponivelBytes,
        modificadoBytes: leituraCpuWindows.modificadoBytes,
        fonteRam: leituraCpuWindows.fonteRam,
        diagnosticoRam: leituraCpuWindows.diagnosticoRam }
    : null;
  const ramColetor = ramFresca || ramDaLeitura;
  const ramCalc = calcularRamUsada(total,
    ramColetor ? { memoriaDisponivelBytes: ramColetor.bytes,
      modificadoBytes: ramColetor.modificadoBytes,
      fonteRam: ramColetor.fonteRam } : null,
    os.freemem()) || { usadaBytes: 0, disponivelBytes: total,
      pct: 0, fonteRam: 'medição aproximada (coletor indisponível)',
      usandoContador: false };
  const usada = ramCalc.usadaBytes;
  const cpu = usoCpu();
  const coletorFresco = !!(leituraCpuWindows
    && Date.now() - leituraCpuWindows.quando <= 15000);
  const fontePrincipal = coletorFresco
    && leituraCpuWindows.fonteCpu === FONTE_CPU_PRINCIPAL;
  return {
    fonteCpu: coletorFresco
      ? (leituraCpuWindows.fonteCpu || 'fonte não declarada pelo coletor')
      : 'medição aproximada (coletor indisponível)',
    fonteRam: ramCalc.fonteRam,
    ramDiagnostico: {
      ...(ramColetor && ramColetor.diagnosticoRam
        ? ramColetor.diagnosticoRam : {}),
      totalBytes: total,
      disponivelEscolhidoBytes: ramCalc.disponivelBytes,
      usadaExibidaBytes: ramCalc.usadaBytes,
      usadaComModificadoBytes: ramCalc.usadaComModificadoBytes,
      modificadoExcluidoBytes: ramCalc.modificadoBytes,
      usandoContador: ramCalc.usandoContador,
      freememBytes: os.freemem(),
    },
    coletorOk: fontePrincipal,
    coletorDegradado: coletorFresco && !fontePrincipal,
    diagnosticoColetor: fontePrincipal ? null : ultimoErroColetor,
    cpu: cpu.media,
    nucleos: cpu.porNucleo,
    nucleosDisponiveis: Array.isArray(cpu.porNucleo),
    ramTotalGB: +(total / 1073741824).toFixed(1),
    ramUsadaGB: +(usada / 1073741824).toFixed(1),
    ramPct: ramCalc.pct,
    uptimeHoras: +(os.uptime() / 3600).toFixed(1),
  };
}

async function metricasExtra() {
  if (process.platform !== 'win32' || !win || win.isDestroyed() || extraRodando) return;
  if (!win.isVisible() || win.isMinimized()) { redeAnterior = null; return; }
  extraRodando = true;
  try {
    const { erro, stdout, stderr } = await executarPowerShell('metricas-extra.ps1', { timeout: 20000 });
    if (!win || win.isDestroyed()) return;
    if (erro) {
      registrarDiagnostico('erro etapa=metricas-extra mensagem='
        + detalheErro(erro, stderr));
      redeAnterior = null;
      win.webContents.send('metricas-extra',
        { gpuPct: null, downloadMbps: null, uploadMbps: null,
          temperaturaCpuC: null, erroColeta: true });
      return;
    }
    let m;
    try { m = JSON.parse(stdout.trim()); }
    catch {
      registrarDiagnostico('erro etapa=metricas-extra mensagem=resposta invalida');
      return;
    }
    const agora = Date.now();
    let downloadMbps = null, uploadMbps = null;
    const recebido = Number(m.redeRecebidoBytes);
    const enviado = Number(m.redeEnviadoBytes);
    const redeOk = Number.isFinite(recebido) && Number.isFinite(enviado)
      && m.redeRecebidoBytes != null && m.redeEnviadoBytes != null;
    if (redeOk && redeAnterior) {
      const dt = (agora - redeAnterior.quando) / 1000;
      const dRecebido = recebido - redeAnterior.recebido;
      const dEnviado = enviado - redeAnterior.enviado;
      // Delta negativo = contador resetado (adaptador reiniciou): descarta a amostra.
      if (dt > 0 && dt <= 30 && dRecebido >= 0 && dEnviado >= 0) {
        downloadMbps = +((dRecebido * 8) / dt / 1e6).toFixed(2);
        uploadMbps = +((dEnviado * 8) / dt / 1e6).toFixed(2);
      }
    }
    redeAnterior = redeOk ? { quando: agora, recebido, enviado } : null;
    const gpu = Number(m.gpuPct);
    const temp = Number(m.temperaturaCpuC);
    // O que está tocando (SMTC, somente leitura): valida e limita textos.
    const midiaBruta = (m.midia && typeof m.midia === 'object') ? m.midia : {};
    const textoMidia = (v) => (typeof v === 'string' && v.trim()) ? v.trim().slice(0, 300) : null;
    const midia = {
      estado: ['tocando', 'pausado', 'parado', 'nada', 'erro'].includes(midiaBruta.estado)
        ? midiaBruta.estado : 'nada',
      titulo: textoMidia(midiaBruta.titulo),
      artista: textoMidia(midiaBruta.artista),
      aplicativo: textoMidia(midiaBruta.aplicativo),
    };
    // GPU: média móvel sobre o valor já agrupado por motor no script
    // (método do Gerenciador). Temperatura: mediana de 3 leituras.
    const gpuSuave = (m.gpuPct != null && Number.isFinite(gpu))
      ? gpuMediaMovel.registrar(Math.max(0, Math.min(100, gpu))) : null;
    const tempSuave = (m.temperaturaCpuC != null && Number.isFinite(temp))
      ? tempMediana.registrar(temp) : null;
    win.webContents.send('metricas-extra', {
      gpuPct: gpuSuave === null ? null : Math.round(gpuSuave),
      temperaturaCpuC: tempSuave === null ? null : +tempSuave.toFixed(1),
      downloadMbps, uploadMbps, midia,
    });
  } finally {
    extraRodando = false;
  }
}

/* ===== Coleta completa ===== */
function coletaFallback() {
  const cpus = os.cpus();
  return {
    coletadoEm: new Date().toISOString().slice(0, 19).replace('T', ' '),
    sistema: {
      windows: null, build: null, arquitetura: os.arch(),
      ultimoBoot: new Date(Date.now() - os.uptime() * 1000).toISOString().slice(0, 19).replace('T', ' '),
      planoEnergia: null, fabricantePc: null, modeloPc: null, tipoPc: null,
      versaoWindows: null,
      placaMaeFabricante: null, placaMaeModelo: null, placaMaeVersao: null,
      biosFabricante: null, biosVersao: null, biosData: null,
      defender: null, ultimaAtualizacao: null,
      plataformaTeste: os.platform() + ' ' + os.release(),
    },
    processador: {
      nome: cpus[0] ? cpus[0].model.trim() : null, fabricante: null,
      nucleos: null, threads: cpus.length,
      clockAtualMHz: cpus[0] ? cpus[0].speed : null, clockMaxMHz: null,
      cacheL2KB: null, cacheL3KB: null, soquete: null, arquitetura: null,
      virtualizacao: null, temperaturaC: null,
    },
    memoria: {
      totalGB: +(os.totalmem() / 1073741824).toFixed(1),
      livreGB: +(os.freemem() / 1073741824).toFixed(1),
      slots: null, modulos: [],
    },
    gpus: [],
    rede: [], audio: [], monitores: [], bateria: null, dispositivosProblema: [],
    armazenamento: { discosFisicos: [], unidades: [] },
    inicializacao: [],
    processos: { total: null, topMemoria: [], topCpu: [] },
    servicosAutomaticos: [],
    programas: [],
  };
}

// Garante o formato esperado pela interface mesmo se a coleta vier parcial.
function normalizarColeta(bruto) {
  const base = coletaFallback();
  if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return null;
  const obj = (v, padrao) => (v && typeof v === 'object' && !Array.isArray(v)) ? { ...padrao, ...v } : padrao;
  const lista = (v) => (Array.isArray(v) ? v.filter((i) => i && typeof i === 'object') : []);
  const d = { ...base, ...bruto };
  d.sistema = obj(bruto.sistema, base.sistema);
  d.processador = obj(bruto.processador, base.processador);
  d.memoria = obj(bruto.memoria, base.memoria);
  d.memoria.modulos = lista(d.memoria.modulos);
  d.gpus = lista(bruto.gpus);
  d.rede = lista(bruto.rede);
  d.audio = lista(bruto.audio);
  d.monitores = lista(bruto.monitores);
  d.dispositivosProblema = lista(bruto.dispositivosProblema);
  d.bateria = (bruto.bateria && typeof bruto.bateria === 'object' && !Array.isArray(bruto.bateria))
    ? bruto.bateria : null;
  const arm = obj(bruto.armazenamento, base.armazenamento);
  d.armazenamento = { discosFisicos: lista(arm.discosFisicos), unidades: lista(arm.unidades) };
  d.inicializacao = lista(bruto.inicializacao);
  const proc = obj(bruto.processos, base.processos);
  d.processos = { total: proc.total ?? null, topMemoria: lista(proc.topMemoria), topCpu: lista(proc.topCpu) };
  d.servicosAutomaticos = Array.isArray(bruto.servicosAutomaticos)
    ? bruto.servicosAutomaticos.filter((s) => typeof s === 'string' && s.trim()) : [];
  d.programas = lista(bruto.programas);
  if (typeof d.coletadoEm !== 'string') d.coletadoEm = base.coletadoEm;
  return d;
}

async function coletar() {
  if (process.platform !== 'win32') return coletaFallback();
  const { erro, stdout, stderr } = await executarPowerShell('coletar.ps1', {
    timeout: 90000, maxBuffer: 16 * 1024 * 1024,
  });
  if (erro) return { erro: 'Falha na coleta' + detalheErro(erro, stderr) + '. Tente atualizar; se repetir, mande um print desta mensagem.' };
  let bruto;
  try { bruto = JSON.parse(stdout.trim()); }
  catch { return { erro: 'Resposta da coleta não reconhecida' + detalheErro(null, stderr) + '.' }; }
  const dados = normalizarColeta(bruto);
  return dados || { erro: 'Resposta da coleta não reconhecida.' };
}

/* ===== IPC: só a página local do próprio app pode chamar ===== */
function remetenteValido(evento) {
  try {
    const url = evento.senderFrame && evento.senderFrame.url;
    return typeof url === 'string' && url.startsWith('file://') && url.endsWith('/src/index.html');
  } catch { return false; }
}
function canal(nome, fn) {
  ipcMain.handle(nome, (evento, ...args) => {
    if (!remetenteValido(evento)) return { ok: false, erro: 'Origem não permitida.' };
    return fn(...args);
  });
}

/* v2.0.0: mídia é só voltar, play/pausa e avançar. */
const ACOES_PERMITIDAS = ['midia-play', 'midia-proxima', 'midia-anterior'];

canal('coletar', coletar);
canal('copiar-diagnostico', () => {
  const m = metricas();
  // v2.0.8: crus de RAM no diagnostico visivel - da para ver
  // se a soma das listas diverge do Available e quanto e o
  // modificado, sem depender de print do Gerenciador.
  const rd = m.ramDiagnostico || {};
  const mbTxt = (bytes) => (Number.isFinite(Number(bytes))
      && bytes !== null && bytes !== undefined)
    ? Math.round(Number(bytes) / 1048576) + ' MB' : 'sem';
  const reservaHardwareBytes = (Number.isFinite(Number(rd.instaladaBytes))
      && Number.isFinite(Number(rd.totalVisivelBytes))
      && rd.instaladaBytes !== null && rd.totalVisivelBytes !== null)
    ? Number(rd.instaladaBytes) - Number(rd.totalVisivelBytes) : null;
  const linhasRam = [
    'RAM crus: total utilizavel (os.totalmem) ' + mbTxt(rd.totalBytes)
      + ' | total visivel (Win32_OperatingSystem) '
      + mbTxt(rd.totalVisivelBytes)
      + ' | instalada (soma dos pentes) ' + mbTxt(rd.instaladaBytes)
      + ' | reserva de hardware ' + mbTxt(reservaHardwareBytes),
    'RAM crus: AvailableMBytes '
      + (Number.isFinite(Number(rd.availableMBytes))
          && rd.availableMBytes !== null
        ? Math.round(Number(rd.availableMBytes)) + ' MB' : 'sem')
      + ' | AvailableBytes ' + mbTxt(rd.availableBytes)
      + ' | soma das listas (livre+zero+standby) '
      + mbTxt(rd.somaListasBytes)
      + ' | diferenca soma-Available '
      + mbTxt(rd.diferencaSomaMenosAvailableBytes),
    'RAM crus: livre+zero ' + mbTxt(rd.livreZeroBytes)
      + ' | standby core ' + mbTxt(rd.standbyCoreBytes)
      + ' | standby normal ' + mbTxt(rd.standbyNormalBytes)
      + ' | standby reserva ' + mbTxt(rd.standbyReserveBytes)
      + ' | modificado (fora do disponivel) '
      + mbTxt(rd.modificadoBytes),
    'RAM crus: disponivel escolhido '
      + mbTxt(rd.disponivelEscolhidoBytes)
      + ' | fonte: ' + m.fonteRam
      + ' | reserva os.freemem() ' + mbTxt(rd.freememBytes),
    // v2.0.9: os dois numeros lado a lado - o exibido (uso
    // ativo, sem o modificado) e o estilo Gerenciador
    // (total - disponivel, com o modificado dentro).
    'RAM crus: exibida (sem o modificado) '
      + mbTxt(rd.usadaExibidaBytes)
      + ' | estilo Gerenciador (total-disponivel) '
      + mbTxt(rd.usadaComModificadoBytes)
      + ' | modificado excluido da exibicao '
      + mbTxt(rd.modificadoExcluidoBytes),
  ];
  let log = '';
  try {
    const destino = path.join(app.getPath('userData'), 'diagnostico-metricas.log');
    log = fs.readFileSync(destino, 'utf8').trim().split('\n').slice(-30).join('\n');
  } catch {}
  const texto = [
    'Diagnostico Analisador de PC v' + app.getVersion(),
    'Fonte CPU: ' + m.fonteCpu,
    'Fonte RAM: ' + m.fonteRam,
    'CPU exibida: ' + m.cpu + '% | RAM exibida: ' + m.ramUsadaGB
      + ' GB de ' + m.ramTotalGB + ' GB (' + m.ramPct + '%)',
    'Coletor ok: ' + m.coletorOk + ' | degradado: ' + m.coletorDegradado,
    'Ultimo erro do coletor: ' + (ultimoErroColetor || 'nenhum'),
    'Consulta do coletor: ' + (ultimaConsultaMs === null ? 'sem' : ultimaConsultaMs + ' ms')
      + ' | janela da amostra: ' + (ultimoIntervaloMs === null ? 'sem' : ultimoIntervaloMs + ' ms'),
    'Nucleos ao vivo: ' + (m.nucleosDisponiveis
      ? m.nucleos.join('/') + '%'
      : 'indisponiveis (sem fonte confiavel por nucleo; total pela soma dos processos)'),
    ultimaAmostraProcessos
      ? 'Soma dos processos: delta ' + ultimaAmostraProcessos.deltaCpuSegundos
        + ' s de CPU na janela | processos contados: '
        + ultimaAmostraProcessos.processosContados + ' | ignorados: '
        + ultimaAmostraProcessos.processosIgnorados
        + ' | processadores logicos: ' + ultimaAmostraProcessos.processadoresLogicos
      : 'Soma dos processos: sem amostra ainda',
    ...linhasRam,
    '--- diagnostico-metricas.log (ultimas linhas) ---',
    log || '(log vazio)',
  ].join('\n');
  // v2.0.7: copiar pelo processo principal (o navigator.clipboard
  // da pagina falhou no PC real, com as permissoes negadas). Se
  // mesmo assim falhar, a tela mostra o texto selecionavel.
  let copiado = false;
  try { clipboard.writeText(texto); copiado = true; } catch {}
  return { ok: true, texto, copiado };
});

/* ===== v3: coleta avançada, rede, relatórios e administrador =====
   Tudo somente leitura. Teste de rede e reabrir elevado só por
   clique explícito do usuário; nenhum comando vem da interface. */
let cacheAvancado = null;
canal('coletar-avancado', async () => {
  if (process.platform !== 'win32') {
    return { ok: false, disponivel: false,
      erro: 'Coleta avançada disponível somente no Windows.',
      admin: false, secoes: {} };
  }
  const { erro, stdout, stderr } = await executarPowerShell(
    'diagnostico-avancado.ps1', { timeout: 180000, maxBuffer: 32 * 1024 * 1024 });
  if (erro) return { ok: false, disponivel: false,
    erro: 'Falha na coleta avançada' + detalheErro(erro, stderr) + '.' };
  try {
    const dados = JSON.parse(stdout.trim());
    cacheAvancado = dados;
    return { ok: true, dados };
  } catch {
    return { ok: false, disponivel: false,
      erro: 'Resposta da coleta avançada não reconhecida' + detalheErro(null, stderr) + '.' };
  }
});
canal('testar-rede', async () => {
  if (process.platform !== 'win32') return { ok: false, erro: 'Disponível somente no Windows.' };
  const { erro, stdout, stderr } = await executarPowerShell('teste-rede.ps1', {
    timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
  if (erro) return { ok: false, erro: 'Falha no teste de rede' + detalheErro(erro, stderr) + '.' };
  try { return { ok: true, dados: JSON.parse(stdout.trim()) }; }
  catch { return { ok: false, erro: 'Resposta do teste de rede não reconhecida.' }; }
});
canal('exportar-relatorio-formato', async (formato, conteudo) => {
  const formatos = {
    txt: { ext: 'txt', nome: 'Texto' },
    html: { ext: 'html', nome: 'Página HTML' },
    json: { ext: 'json', nome: 'JSON' },
    pdf: { ext: 'pdf', nome: 'PDF' },
  };
  const f = formatos[formato];
  if (!f || typeof conteudo !== 'string' || conteudo.length > 8 * 1024 * 1024) {
    return { ok: false, erro: 'Relatório inválido.' };
  }
  const r = await dialog.showSaveDialog(win, {
    title: 'Exportar relatório técnico',
    defaultPath: 'relatorio-tecnico-pc.' + f.ext,
    filters: [{ name: f.nome, extensions: [f.ext] }],
  });
  if (r.canceled || !r.filePath) return { ok: false, cancelado: true };
  try {
    if (formato !== 'pdf') {
      fs.writeFileSync(r.filePath, conteudo, 'utf8');
    } else {
      // PDF a partir do HTML do relatório, em janela oculta e isolada.
      const tempHtml = path.join(app.getPath('userData'),
        'relatorio-' + crypto.randomBytes(8).toString('hex') + '.html');
      fs.writeFileSync(tempHtml, conteudo, 'utf8');
      const janelaPdf = new BrowserWindow({ show: false,
        webPreferences: { sandbox: true, contextIsolation: true,
          nodeIntegration: false } });
      try {
        janelaPdf.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        await janelaPdf.loadFile(tempHtml);
        const pdf = await janelaPdf.webContents.printToPDF({
          printBackground: true, pageSize: 'A4',
          margins: { marginType: 'default' } });
        fs.writeFileSync(r.filePath, pdf);
      } finally {
        janelaPdf.destroy();
        try { fs.unlinkSync(tempHtml); } catch {}
      }
    }
    return { ok: true, caminho: r.filePath };
  } catch (e) {
    return { ok: false, erro: 'Não consegui salvar: ' + e.message };
  }
});
canal('reabrir-admin', async () => {
  if (process.platform !== 'win32') return { ok: false, erro: 'Disponível somente no Windows.' };
  // Elevação só por clique explícito. O caminho do executável é
  // passado por variável de ambiente, nunca montado em comando livre.
  const { erro, stderr } = await executarPowerShell('reabrir-admin.ps1', {
    timeout: 30000, env: { ANALISADOR_EXE: process.execPath } });
  if (erro) return { ok: false,
    erro: 'Não consegui reabrir como administrador' + detalheErro(erro, stderr) + '.' };
  saindo = true;
  setTimeout(() => app.quit(), 400);
  return { ok: true };
});

canal('exportar-relatorio', async (texto) => {
  if (typeof texto !== 'string' || texto.length > 2 * 1024 * 1024) {
    return { ok: false, erro: 'Relatório inválido.' };
  }
  const r = await dialog.showSaveDialog(win, {
    title: 'Exportar relatório',
    defaultPath: 'relatorio-pc.txt',
    filters: [{ name: 'Texto', extensions: ['txt'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false, cancelado: true };
  try {
    fs.writeFileSync(r.filePath, texto, 'utf8');
    return { ok: true, caminho: r.filePath };
  } catch (e) {
    return { ok: false, erro: 'Não consegui salvar: ' + e.message };
  }
});
canal('acao', async (acao) => {
  if (!ACOES_PERMITIDAS.includes(acao)) return { ok: false, erro: 'Ação não permitida.' };
  if (process.platform !== 'win32') return { ok: false, erro: 'Disponível somente no Windows.' };
  const { erro, stdout, stderr } = await executarPowerShell('acoes.ps1', {
    timeout: 30000, env: { ANALISADOR_ACAO: acao },
  });
  if (erro) return { ok: false, erro: 'Não consegui executar' + detalheErro(erro, stderr) + '.' };
  return { ok: true, resultado: stdout.trim() };
});
canal('janela-aparencia', (opcoes) => {
  // Transparência (30% a 100% de opacidade) e sempre acima das outras
  // janelas. Valores validados aqui: a janela nunca some de vez.
  if (!win || win.isDestroyed()) return { ok: false };
  const o = (opcoes && typeof opcoes === 'object') ? opcoes : {};
  const opacidade = Math.min(100, Math.max(30, Math.round(Number(o.opacidade) || 100)));
  const sempreAcima = o.sempreAcima === true;
  win.setOpacity(opacidade / 100);
  win.setAlwaysOnTop(sempreAcima);
  return { ok: true, opacidade, sempreAcima, opacidadeReal: win.getOpacity(),
    sempreAcimaReal: win.isAlwaysOnTop() };
});
canal('tela-cheia', () => {
  if (!win) return false;
  win.setFullScreen(!win.isFullScreen());
  return win.isFullScreen();
});
canal('iniciar-com-windows', (ligar) => {
  if (typeof ligar === 'boolean') app.setLoginItemSettings({ openAtLogin: ligar });
  return app.getLoginItemSettings().openAtLogin;
});
/* ===== Bandeja e janela ===== */
function iconeBandeja() {
  // Ícone de processador (assets/icon.png), o mesmo do executável.
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'icon.png'));
    if (!img.isEmpty()) return img.resize({ width: 32, height: 32 });
  } catch {}
  return nativeImage.createEmpty();
}

function mostrarJanela() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
function criarBandeja() {
  try {
    bandeja = new Tray(iconeBandeja());
    bandeja.setToolTip('Analisador de PC');
    bandeja.setContextMenu(Menu.buildFromTemplate([
      { label: 'Mostrar painel', click: mostrarJanela },
      { label: 'Tela cheia', click: () => { mostrarJanela(); if (win) win.setFullScreen(true); } },
      { type: 'separator' },
      { label: 'Sair', click: () => { saindo = true; app.quit(); } },
    ]));
    bandeja.on('click', () => { if (win) { win.isVisible() ? win.hide() : mostrarJanela(); } });
  } catch { bandeja = null; }
}

/* Menu de edição: papéis nativos (roles) garantem Ctrl+C/X/V/A e o menu do
   botão direito nos campos de texto, sem código de clipboard na página. */
function montarMenuContexto(params) {
  const p = params || {};
  const flags = p.editFlags || {};
  const editavel = !!p.isEditable;
  const temSelecao = !!(p.selectionText && p.selectionText.trim());
  if (!editavel && !temSelecao) return null;
  const itens = [];
  if (editavel) {
    itens.push(
      { label: 'Desfazer', role: 'undo', enabled: flags.canUndo !== false },
      { label: 'Refazer', role: 'redo', enabled: flags.canRedo !== false },
      { type: 'separator' },
      { label: 'Recortar', role: 'cut', enabled: temSelecao && flags.canCut !== false },
    );
  }
  itens.push({ label: 'Copiar', role: 'copy', enabled: temSelecao && flags.canCopy !== false });
  if (editavel) {
    itens.push(
      { label: 'Colar', role: 'paste', enabled: flags.canPaste !== false },
      { type: 'separator' },
      { label: 'Selecionar tudo', role: 'selectAll', enabled: flags.canSelectAll !== false },
    );
  }
  return Menu.buildFromTemplate(itens);
}
function instalarMenuEdicao() {
  // Barra de menus fica oculta (autoHideMenuBar), mas os atalhos de edição
  // do menu continuam valendo no Windows.
  Menu.setApplicationMenu(Menu.buildFromTemplate([{
    label: 'Editar',
    submenu: [
      { label: 'Desfazer', role: 'undo' },
      { label: 'Refazer', role: 'redo' },
      { type: 'separator' },
      { label: 'Recortar', role: 'cut' },
      { label: 'Copiar', role: 'copy' },
      { label: 'Colar', role: 'paste' },
      { type: 'separator' },
      { label: 'Selecionar tudo', role: 'selectAll' },
    ],
  }]));
}

function limitesValidos(limites) {
  const largura = Math.max(560, Math.min(7680, Number(limites.width) || 1280));
  const altura = Math.max(360, Math.min(4320, Number(limites.height) || 820));
  let x = Number(limites.x), y = Number(limites.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { width: largura, height: altura };
  // Se a posição salva caiu fora de todas as telas (monitor desconectado), centraliza.
  const visivel = screen.getAllDisplays().some((tela) => {
    const a = tela.workArea;
    return x + 120 > a.x && x < a.x + a.width - 80 && y + 60 > a.y && y < a.y + a.height - 40;
  });
  if (!visivel) return { width: largura, height: altura };
  return { width: largura, height: altura, x, y };
}

function criarJanela() {
  const cfg = lerConfig();
  const limites = (cfg.janela && typeof cfg.janela === 'object') ? cfg.janela : {};
  win = new BrowserWindow({
    ...limitesValidos(limites),
    minWidth: 560, minHeight: 360,
    backgroundColor: '#05070d',
    autoHideMenuBar: true,
    title: 'Analisador de PC',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      // Painel em tempo real: timers e relógio não podem dormir sem foco.
      backgroundThrottling: false,
    },
  });
  if (limites.telaCheia) win.setFullScreen(true);

  // Navegação travada na página local; nada de janela nova a partir de embeds.
  win.webContents.on('will-navigate', (evento, url) => {
    if (!(url.startsWith('file://') && url.endsWith('/src/index.html'))) evento.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-attach-webview', (evento) => evento.preventDefault());

  // Menu de contexto padrão nos campos de texto (colar/copiar/recortar).
  // O Electron não traz esse menu pronto: sem isto, o botão direito nas
  // notas/buscas não faz nada — foi o que o usuário relatou.
  win.webContents.on('context-menu', (_evento, params) => {
    const menu = montarMenuContexto(params);
    if (menu) menu.popup({ window: win });
  });

  win.loadFile(path.join(__dirname, 'index.html'));

  const guardarLimites = () => {
    if (!win || win.isDestroyed()) return;
    clearTimeout(timerSalvarLimites);
    timerSalvarLimites = setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      const c = lerConfig();
      delete c.atalhos; // v2.0.0: atalhos rápidos removidos
      const anterior = (c.janela && typeof c.janela === 'object') ? c.janela : {};
      // Em tela cheia, mantém o tamanho/posição de janela normal.
      c.janela = win.isFullScreen()
        ? { ...anterior, telaCheia: true }
        : { ...win.getBounds(), telaCheia: false };
      salvarConfig(c);
    }, 300);
  };
  win.on('resize', guardarLimites);
  win.on('move', guardarLimites);
  win.on('enter-full-screen', guardarLimites);
  win.on('leave-full-screen', guardarLimites);

  win.webContents.on('did-finish-load', () => {
    medidorCpu.reiniciar();
    gpuMediaMovel.reiniciar(); tempMediana.reiniciar(); redeAnterior = null;
    if (timerMetricas) clearInterval(timerMetricas);
    if (timerExtra) clearInterval(timerExtra);
    win.webContents.send('metricas', metricas());
    timerMetricas = setInterval(() => {
      if (win && !win.isDestroyed()) win.webContents.send('metricas', metricas());
    }, 1000);
    metricasExtra();
    timerExtra = setInterval(metricasExtra, 20000);
    if (!app.isPackaged) modoPrint();
  });

  win.on('close', (evento) => {
    // Fechar esconde na bandeja; sair é pelo menu da bandeja.
    if (!saindo && bandeja) { evento.preventDefault(); win.hide(); }
  });
  win.on('closed', () => {
    if (timerMetricas) clearInterval(timerMetricas);
    if (timerExtra) clearInterval(timerExtra);
    win = null;
  });
}

/* Prints/testes de auditoria: harness em testes/modo-print.js, fora do
   pacote; só carrega em desenvolvimento com PC_ANALYZER_SHOT definido. */
async function modoPrint() {
  if (app.isPackaged || !process.env.PC_ANALYZER_SHOT) return;
  try {
    await require('../testes/modo-print.js')({
      app, fs, path, win, montarMenuContexto,
      sair: () => { saindo = true; },
    });
  } catch (e) { console.error('modoPrint falhou:', e); saindo = true; app.quit(); }
}

/* ===== Inicialização ===== */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', mostrarJanela);
  app.whenReady().then(() => {
    // Sem player/metronomo/afinador (v1.4.0) e sem historico de
    // copiar/colar (v2.0.0): nenhuma permissao especial e concedida.
    session.defaultSession.setPermissionRequestHandler((_wc, _permissao, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    instalarMenuEdicao();
    iniciarColetorCpu();
    criarJanela();
    criarBandeja();
  });
  app.on('before-quit', () => { saindo = true; pararColetorCpu(); });
  app.on('window-all-closed', () => app.quit());
}
