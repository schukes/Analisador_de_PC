'use strict';
const { app, BrowserWindow, ipcMain, dialog, Tray, Menu, nativeImage, session, screen } = require('electron');
const { execFile, spawn } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { criarMedidorCpu } = require('./cpu-uso');
const { validarLeituraCpuWindows, criarSuavizadorCpuWindows } = require('./cpu-windows');
const { criarMediana, criarMediaMovel } = require('./suavizacao');

let win = null;
let bandeja = null;
let saindo = false;
let timerMetricas = null;
let timerExtra = null;
const medidorCpu = criarMedidorCpu({ janelaMs: 3000 });
// Suavização das outras métricas ao vivo (v2.0.1): RAM e temperatura
// por mediana de poucas amostras; GPU por média móvel. Tira o tremido
// da amostragem sem mascarar mudança de verdade.
const ramMediana = criarMediana(5);
const gpuMediaMovel = criarMediaMovel(0.6);
const tempMediana = criarMediana(3);
let redeAnterior = null;
// v2.0.2: uso de CPU no Windows vem do contador PercentProcessorUtility
// (o mesmo do Gerenciador de Tarefas), lido por um PowerShell
// persistente. Os tempos brutos de os.cpus() distorciam com nucleo
// estacionado/turbo no Ryzen (89% mostrado em uso leve real de ~28%).
let coletorCpu = null;
let leituraCpuWindows = null; // { quando, media, porNucleo }
let reiniciosColetorCpu = 0;
const suavizadorCpu = criarSuavizadorCpuWindows();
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
    execFile('powershell.exe', argumentos,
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
  if (leituraCpuWindows && Date.now() - leituraCpuWindows.quando <= 6000) {
    return { media: leituraCpuWindows.media, porNucleo: leituraCpuWindows.porNucleo };
  }
  // Reserva (fora do Windows ou coletor indisponivel): tempos de
  // os.cpus() pelo tempo real decorrido numa janela de ~3 s.
  const medido = medidorCpu.registrar(os.cpus(), Date.now());
  if (medido) return medido;
  const quantos = os.cpus().length;
  return { media: 0, porNucleo: Array.from({ length: quantos }, () => 0) };
}

function iniciarColetorCpu() {
  if (process.platform !== 'win32' || coletorCpu) return;
  let conteudo;
  try { conteudo = lerScript('cpu-coletor.ps1'); } catch { return; }
  const codificado = codificarScript(conteudo);
  if (codificado.length > 30000) return;
  let filho;
  try {
    filho = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-EncodedCommand', codificado],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return; }
  coletorCpu = filho;
  let resto = '';
  filho.stdout.setEncoding('utf8');
  filho.stdout.on('data', (trecho) => {
    resto += trecho;
    let corte;
    while ((corte = resto.indexOf('\n')) >= 0) {
      const linha = resto.slice(0, corte).trim();
      resto = resto.slice(corte + 1);
      if (!linha) continue;
      let bruto;
      try { bruto = JSON.parse(linha); } catch { continue; }
      const leitura = validarLeituraCpuWindows(bruto, os.cpus().length);
      if (!leitura) continue;
      const suave = suavizadorCpu.registrar(leitura);
      if (suave) {
        leituraCpuWindows = {
          quando: Date.now(), ...suave,
          memoriaDisponivelBytes: leitura.memoriaDisponivelBytes,
        };
      }
      reiniciosColetorCpu = 0;
    }
    if (resto.length > 65536) resto = '';
  });
  filho.on('error', () => {});
  filho.on('exit', () => {
    if (coletorCpu === filho) coletorCpu = null;
    leituraCpuWindows = null;
    suavizadorCpu.reiniciar();
    // Reinicia poucas vezes; se o coletor nao vingar, fica a reserva.
    if (!saindo && reiniciosColetorCpu < 5) {
      reiniciosColetorCpu += 1;
      setTimeout(iniciarColetorCpu, 3000 * reiniciosColetorCpu);
    }
  });
}

function pararColetorCpu() {
  if (coletorCpu) {
    const filho = coletorCpu;
    coletorCpu = null;
    try { filho.kill(); } catch {}
  }
  leituraCpuWindows = null;
}

function metricas() {
  const total = os.totalmem();
  // os.freemem() no Windows é a memória DISPONÍVEL (livre + cache que o
  // Windows libera na hora), igual ao "em uso" do Gerenciador de Tarefas:
  // cache não conta como uso. A mediana de 5 amostras de 1 s tira a
  // oscilação pequena da amostragem sem esconder mudança real.
  // v2.0.2: disponivel pelo contador do Windows (o mesmo do
  // Gerenciador) quando o coletor esta fresco; a fonte anterior
  // contava ~2 GB a mais no PC real. Reserva: os.freemem().
  const disponivelContador = (leituraCpuWindows
    && Date.now() - leituraCpuWindows.quando <= 6000
    && Number.isFinite(leituraCpuWindows.memoriaDisponivelBytes)
    && leituraCpuWindows.memoriaDisponivelBytes > 0
    && leituraCpuWindows.memoriaDisponivelBytes <= total)
    ? leituraCpuWindows.memoriaDisponivelBytes : null;
  const usadaBruta = Math.max(0,
    total - (disponivelContador !== null ? disponivelContador : os.freemem()));
  const usada = ramMediana.registrar(usadaBruta) ?? usadaBruta;
  const cpu = usoCpu();
  return {
    cpu: cpu.media,
    nucleos: cpu.porNucleo,
    ramTotalGB: +(total / 1073741824).toFixed(1),
    ramUsadaGB: +(usada / 1073741824).toFixed(1),
    ramPct: total > 0 ? Math.round(100 * usada / total) : 0,
    uptimeHoras: +(os.uptime() / 3600).toFixed(1),
  };
}

async function metricasExtra() {
  if (process.platform !== 'win32' || !win || win.isDestroyed() || extraRodando) return;
  if (!win.isVisible() || win.isMinimized()) { redeAnterior = null; return; }
  extraRodando = true;
  try {
    const { erro, stdout } = await executarPowerShell('metricas-extra.ps1', { timeout: 20000 });
    if (erro || !win || win.isDestroyed()) return;
    let m;
    try { m = JSON.parse(stdout.trim()); } catch { return; }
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
  // notas/buscas não faz nada — foi o que o Tiago relatou.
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
    medidorCpu.reiniciar(); ramMediana.reiniciar();
    gpuMediaMovel.reiniciar(); tempMediana.reiniciar(); redeAnterior = null;
    if (timerMetricas) clearInterval(timerMetricas);
    if (timerExtra) clearInterval(timerExtra);
    win.webContents.send('metricas', metricas());
    timerMetricas = setInterval(() => {
      if (win && !win.isDestroyed()) win.webContents.send('metricas', metricas());
    }, 1000);
    metricasExtra();
    timerExtra = setInterval(metricasExtra, 10000);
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
