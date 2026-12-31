/* Modo de prints/testes (auditoria v2.0.0): só em desenvolvimento,
   nunca no pacote entregue (só roda se o app não estiver empacotado e a
   variável PC_ANALYZER_SHOT apontar para a pasta de prints). */
'use strict';
module.exports = async function modoPrint(ctx) {
  const { app, fs, path, montarMenuContexto } = ctx;
  const win = ctx.win;
  const pasta = process.env.PC_ANALYZER_SHOT;
  if (!pasta) return;
  const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
  win.webContents.on('console-message', (_e, nivel, mensagem) => {
    if (nivel >= 2) console.error('[renderer]', mensagem);
  });
  const js = async (codigo) => {
    try { return await win.webContents.executeJavaScript(codigo); }
    catch (e) {
      console.error('JS falhou:', codigo.slice(0, 160).replace(/\s+/g, ' '));
      throw e;
    }
  };
  const print = async (nome) => {
    await esperar(650);
    fs.writeFileSync(path.join(pasta, nome), (await win.webContents.capturePage()).toPNG());
  };
  const teste = {};
  await esperar(4000);

  /* Abas principais (prints para conferência visual). */
  win.setSize(1920, 1080);
  await esperar(600);
  for (const aba of ['painel', 'geral', 'hardware', 'temperaturas', 'monitoramento',
    'problemas', 'processador', 'memoria', 'video', 'armazenamento', 'rede',
    'sistema', 'inicializacao', 'processos', 'servicos', 'programas',
    'relatorios', 'personalizar']) {
    await js(`document.querySelector('[data-aba="${aba}"]').click();
      document.getElementById('conteudo').scrollTop = 0;`);
    await print('print-' + aba + '.png');
  }

  /* Removidos na v2 e desenho fixo do painel. */
  await js(`document.querySelector('[data-aba="painel"]').click();`);
  await esperar(600);
  teste.removidos = await js(`(() => ({
    semHistorico: !document.querySelector('#historico-lista')
      && !document.body.textContent.includes('Histórico de copiar'),
    semNotas: !document.querySelector('#notas'),
    semAtalhos: !document.querySelector('#atalhos'),
    semTimer: !document.querySelector('#timer'),
    semEditarPainel: !document.querySelector('#btn-editar-painel'),
    semVolume: !document.querySelector('[data-acao="volume-mais"],[data-acao="volume-mudo"],[data-acao="microfone-mudo"]'),
    botoesMidia: [...document.querySelectorAll('[data-acao]')].map((b) => b.dataset.acao),
    areasPainel: [...document.querySelectorAll('#painel-fixo > .cartao')].map((e) => e.className),
    relogio: document.getElementById('relogio').textContent,
    data: document.getElementById('data-hoje').textContent,
    cidadePadrao: document.getElementById('tempo-cidade').textContent,
    semIframe: !document.querySelector('iframe'),
    ponteSemClipboard: !('areaTransferenciaLer' in window.pc) && !('atalhosLer' in window.pc),
    chavesAntigasApagadas: localStorage.getItem('historico-copiar-colar') === null
      && localStorage.getItem('notas-painel') === null,
  }))()`);

  /* Segurança na página. */
  teste.segurancaPagina = await js(`(() => {
    const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]').content;
    return {
      csp,
      semFrameSrc: !csp.includes('frame-src'),
      scriptSoLocal: csp.includes("script-src 'self'"),
      semScriptRemoto: ![...document.scripts].some((s) => /^https?:/.test(s.src)),
      semNode: typeof require === 'undefined' && typeof process === 'undefined',
    };
  })()`);

  /* Tempo com ícones (dados simulados, sem rede no ambiente). */
  teste.tempoIcones = await js(`(() => {
    mostrarTempo({ current: { temperature_2m: 30, relative_humidity_2m: 60, weather_code: 0, is_day: 1 },
      daily: { time: ['2026-12-30','2026-12-31','2027-01-01','2027-01-02'],
        weather_code: [95, 61, 2, 0], temperature_2m_min: [24,21,21,22],
        temperature_2m_max: [32,30,31,33], precipitation_probability_max: [65,80,20,5] } });
    const corpo = document.getElementById('tempo-corpo');
    return {
      iconeAtual: corpo.querySelector('.tempo-icone').textContent,
      iconesDias: [...corpo.querySelectorAll('.tempo-dia .icone')].map((e) => e.textContent),
      texto: corpo.textContent.replace(/\\s+/g, ' ').trim(),
      mapa: { sol: iconeTempo(0,true), noite: iconeTempo(0,false), nuvem: iconeTempo(3),
        chuva: iconeTempo(63), tempestade: iconeTempo(95), neblina: iconeTempo(45) },
    };
  })()`);
  await esperar(500);
  await print('print-painel-tempo-icones.png');

  /* Mídia: só voltar/play/avançar + tocando agora (simulado). */
  teste.midiaSimulada = await js(`(() => {
    const ler = () => ({ titulo: document.getElementById('midia-titulo').textContent,
      detalhe: document.getElementById('midia-detalhe').textContent });
    mostrarMidia({ estado:'tocando', titulo:'Música de Exemplo', artista:'Artista Exemplo', aplicativo:'Spotify' });
    const tocando = ler();
    mostrarMidia({ estado:'pausado', titulo:'Vídeo de Exemplo', artista:null, aplicativo:'Google Chrome' });
    const pausado = ler();
    mostrarMidia({ estado:'nada', titulo:null, artista:null, aplicativo:null });
    const nada = ler();
    mostrarMidia({ estado:'erro', titulo:null, artista:null, aplicativo:null });
    const erro = ler();
    mostrarMidia({ estado:'tocando', titulo:'<img src=x onerror=alert(1)>', artista:'<b>x</b>', aplicativo:'Spotify' });
    const xss = { ...ler(), semHtmlInjetado: !document.querySelector('.area-midia img, .area-midia b') };
    mostrarMidia({ estado:'tocando', titulo:'Música de Exemplo', artista:'Artista Exemplo', aplicativo:'Spotify' });
    return { tocando, pausado, nada, erro, xss,
      botoes: [...document.querySelectorAll('[data-acao]')].map((b) => b.dataset.acao) };
  })()`);
  await esperar(500);
  await print('print-midia-tocando.png');

  /* Análise de problemas: cenários simulados (saudável e com problemas). */
  teste.problemas = await js(`(() => {
    const saudavel = JSON.parse(JSON.stringify(dados));
    saudavel.armazenamento.unidades = [{ letra:'C:', totalGB:500, livreGB:250 }];
    saudavel.armazenamento.discosFisicos = [{ nome:'SSD Exemplo', tipo:'SSD', barramento:'NVMe', saude:'Healthy', statusOperacional:'OK' }];
    saudavel.memoria = { totalGB:32, livreGB:16, slots:4,
      modulos:[{slot:'A1',capacidadeGB:16,velocidadeMHz:3200,velocidadeConfiguradaMHz:3200},
               {slot:'B1',capacidadeGB:16,velocidadeMHz:3200,velocidadeConfiguradaMHz:3200}] };
    saudavel.inicializacao = [{ nome:'Um' }];
    saudavel.sistema.defender = { ativo:true, tempoReal:true, passivo:false,
      assinaturas:new Date().toISOString().slice(0,10),
      ultimaVerificacaoRapida:new Date().toISOString().slice(0,10) };
    saudavel.sistema.ultimaAtualizacao = { codigo:'KB000', data:new Date().toISOString().slice(0,10) };
    saudavel.sistema.ultimoBoot = new Date().toISOString().slice(0,19).replace('T',' ');
    saudavel.sistema.planoEnergia = 'Alto desempenho';
    saudavel.gpus = [{ nome:'GPU Exemplo', dataDriver:new Date().toISOString().slice(0,10), driver:'1.0' }];
    saudavel.rede = []; saudavel.dispositivosProblema = []; saudavel.bateria = null;
    saudavel.processador.temperaturaC = 55;
    saudavel.processos.topMemoria = [{ nome:'pequeno', memoriaMB:100, instancias:1 }];
    const comProblemas = JSON.parse(JSON.stringify(saudavel));
    comProblemas.armazenamento.unidades = [{ letra:'C:', totalGB:500, livreGB:10 }];
    comProblemas.armazenamento.discosFisicos = [{ nome:'HDD Velho', tipo:'HDD', barramento:'SATA', saude:'Warning', statusOperacional:'OK' }];
    comProblemas.memoria.totalGB = 4; comProblemas.memoria.livreGB = 0.1;
    comProblemas.inicializacao = Array.from({length:15}, (_,i)=>({nome:'P'+i}));
    comProblemas.sistema.defender = { ativo:false, tempoReal:false, passivo:false,
      assinaturas:'2020-01-01', ultimaVerificacaoRapida:'2020-01-01' };
    comProblemas.sistema.ultimaAtualizacao = { codigo:'KB1', data:'2020-01-01' };
    comProblemas.gpus = [{ nome:'GPU Antiga', dataDriver:'2020-01-01', driver:'1.0' }];
    comProblemas.dispositivosProblema = [{ nome:'Dispositivo X', codigoErro:28 }];
    comProblemas.processador.temperaturaC = 95;
    const ps = analisarProblemas(saudavel);
    const pp = analisarProblemas(comProblemas);
    const zero = JSON.parse(JSON.stringify(saudavel));
    zero.armazenamento.unidades = [{ letra:'C:', totalGB:0, livreGB:0 }];
    return {
      saudavelQtd: ps.length, saudavelNota: notaSaude(ps),
      problemasQtd: pp.length, problemasNota: notaSaude(pp),
      gravidades: pp.map((p) => p.gravidade),
      titulos: pp.map((p) => p.titulo),
      todosComSugestao: pp.every((p) => p.explicacao && p.sugestao),
      ordenadoPorGravidade: pp[0].gravidade === 'critico',
      discoZeroNaN: JSON.stringify(avaliar(zero)).includes('NaN'),
    };
  })()`);

  /* Visão geral: cada peça individual (com dados ricos simulados). */
  teste.visaoGeralPecas = await js(`(() => {
    const d = JSON.parse(JSON.stringify(dados));
    d.processador = { nome:'CPU Exemplo 5600', fabricante:'AMD', nucleos:6, threads:12,
      clockAtualMHz:3700, clockMaxMHz:4400, cacheL2KB:3072, cacheL3KB:32768,
      soquete:'AM4', arquitetura:'x64', virtualizacao:true, temperaturaC:55 };
    d.sistema = { ...d.sistema, fabricantePc:'Marca PC', modeloPc:'Modelo X', tipoPc:'Desktop',
      placaMaeFabricante:'ASUS', placaMaeModelo:'B550 Exemplo', placaMaeVersao:'Rev 1',
      biosFabricante:'AMI', biosVersao:'1.2', biosData:'2025-01-10' };
    d.memoria = { totalGB:32, livreGB:16, slots:4, modulos:[
      { slot:'DIMM_A1', banco:'BANK 0', capacidadeGB:16, tipo:26, velocidadeMHz:3200,
        velocidadeConfiguradaMHz:3200, fabricante:'Kingston', modeloPeca:'KF3200', tensaoV:1.35, formato:'DIMM' },
      { slot:'DIMM_B1', banco:'BANK 1', capacidadeGB:16, tipo:26, velocidadeMHz:3200,
        velocidadeConfiguradaMHz:3200, fabricante:'Kingston', modeloPeca:'KF3200', tensaoV:1.35, formato:'DIMM' }] };
    d.gpus = [{ nome:'GPU Exemplo', fabricante:'AMD', processadorVideo:'GPU Exemplo',
      vramGB:8, driver:'31.0', dataDriver:'2026-01-01', resolucao:'1920 x 1080 @ 60 Hz', bitsCor:32, estado:'OK' }];
    d.armazenamento.discosFisicos = [{ nome:'SSD Exemplo 1TB', modelo:'SSD Exemplo', fabricante:'Kingston',
      tipo:'SSD', barramento:'NVMe', tamanhoGB:1000, saude:'Healthy', statusOperacional:'OK', firmware:'1.0' }];
    d.rede = [{ nome:'Ethernet', descricao:'Realtek Exemplo', estado:'Up', velocidadeLink:'1 Gbps',
      tipoMidia:'802.3', driver:'10.0', dataDriver:'2025-06-01' }];
    d.audio = [{ nome:'Áudio Exemplo', fabricante:'Realtek', estado:'OK' }];
    d.monitores = [{ nome:'Monitor Exemplo', fabricante:'LG', estado:'OK' }];
    const html = componentesIndividuais(d);
    const caixa = document.createElement('div'); caixa.innerHTML = html;
    return {
      cartoes: caixa.querySelectorAll('.componente').length,
      titulos: [...caixa.querySelectorAll('h3')].map((e) => e.textContent),
      temMarcaMemoria: html.includes('Kingston') && html.includes('KF3200'),
      temDriverVideo: html.includes('31.0'),
      temPlacaMae: html.includes('B550 Exemplo'),
      temRedeSemIpMac: html.includes('Realtek Exemplo') && !/\\b\\d{1,3}(\\.\\d{1,3}){3}\\b/.test(html),
    };
  })()`);

  /* Migração de preferências antigas (com cartões/tamanhos) e corrompidas. */
  teste.migracaoPrefs = await js(`(() => {
    localStorage.setItem('personalizacao-v1', JSON.stringify({
      ordem:['historico','notas','atalhos','timer','relogio'], ocultos:['tempo'],
      larguras:{ notas:'inteiro' }, alturas:{ relogio:'alta' },
      destaque:'#8b5cf6', fundo:'mais-escuro', fonte:'grande',
      opacidade:70, sempreAcima:true, escurecer:60 }));
    const migrado = lerPrefs();
    localStorage.setItem('personalizacao-v1', JSON.stringify({
      destaque:'red;evil', fundo:'claro', fonte:'gigante',
      imagemFundo:'https://exemplo.com/x.png', opacidade:5, escurecer:999 }));
    const seguro = lerPrefs();
    localStorage.removeItem('personalizacao-v1'); prefs = lerPrefs();
    aplicarPersonalizacao();
    return {
      manteveAparencia: migrado.destaque === '#8b5cf6' && migrado.fundo === 'mais-escuro'
        && migrado.fonte === 'grande' && migrado.opacidade === 70 && migrado.sempreAcima === true,
      semCartaoNasPrefs: !('ordem' in migrado) && !('larguras' in migrado) && !('alturas' in migrado),
      corrompidoSeguro: seguro.destaque === '#2f7bff' && seguro.fundo === 'padrao'
        && seguro.fonte === 'normal' && seguro.imagemFundo === null
        && seguro.opacidade === 30 && seguro.escurecer === 95,
    };
  })()`);

  /* Personalizar: cidade, transparência, sempre acima, iniciar. */
  await js(`document.querySelector('[data-aba="personalizar"]').click();
    document.getElementById('conteudo').scrollTop = 0;`);
  await esperar(500);
  await print('print-personalizar.png');
  teste.personalizar = await js(`(() => ({
    cidadeAtual: document.getElementById('cidade-atual').textContent,
    temBuscaCidade: !!document.getElementById('cidade-busca'),
    temIniciarWindows: !!document.getElementById('chk-iniciar'),
    semCartaoConfig: !document.querySelector('#widgets-config'),
  }))()`);
  teste.janelaAparencia = await js(`(async () => {
    const slider = document.getElementById('opacidade');
    slider.value = '60';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    const chk = document.getElementById('sempre-acima');
    chk.checked = true;
    chk.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 500));
    const salvo = JSON.parse(localStorage.getItem('personalizacao-v1'));
    const ipc = await window.pc.janelaAparencia({ opacidade: 5, sempreAcima: true });
    return {
      controleExiste: !!slider && slider.min === '30' && slider.max === '100',
      salvoOpacidade: salvo.opacidade, salvoSempreAcima: salvo.sempreAcima,
      minimoAplicadoNoMain: ipc.opacidade,
      botaoPainel: document.getElementById('btn-sempre-acima').textContent,
    };
  })()`);
  await esperar(400);
  teste.janelaAparenciaReal = { opacidadeJanela: win.getOpacity(), sempreAcimaJanela: win.isAlwaysOnTop() };
  await js(`document.getElementById('janela-normal').click();
    document.querySelector('[data-aba="painel"]').click();`);
  await esperar(600);
  teste.janelaNormal = { opacidadeJanela: win.getOpacity(), sempreAcimaJanela: win.isAlwaysOnTop(),
    prefs: await js(`({ opacidade: prefs.opacidade, sempreAcima: prefs.sempreAcima })`) };

  /* Colar num campo de texto (cidade) com Ctrl+V real. */
  await js(`document.querySelector('[data-aba="personalizar"]').click();`);
  await esperar(400);
  const { clipboard } = require('electron');
  await clipboard.writeText('Londrina');
  await js(`(() => { const el = document.getElementById('cidade-busca');
    el.value = ''; el.focus(); })()`);
  await esperar(250);
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'V', modifiers: ['control'] });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'V', modifiers: ['control'] });
  await esperar(600);
  teste.colarCampoCidade = await js(`document.getElementById('cidade-busca').value`);
  const menuEditavel = montarMenuContexto({ isEditable: true, selectionText: 'abc',
    editFlags: { canUndo: true, canRedo: false, canCut: true, canCopy: true,
      canPaste: true, canSelectAll: true } });
  teste.menuContextoItens = menuEditavel ? menuEditavel.items.map((i) => i.label || i.type) : null;
  teste.menuContextoColarAtivo = !!(menuEditavel
    && menuEditavel.items.some((i) => i.label === 'Colar' && i.enabled));
  await js(`document.getElementById('cidade-busca').value = '';
    document.querySelector('[data-aba="painel"]').click();`);

  /* Barra recolhível + título inteiro. */
  win.setSize(1920, 1080);
  await js(`if (!document.body.classList.contains('barra-recolhida'))
      document.getElementById('btn-barra-recolher').click();`);
  await esperar(800);
  teste.barraRecolhida = await js(`(() => {
    const titulo = document.querySelector('.painel-topo h1').getBoundingClientRect();
    const botao = document.getElementById('btn-barra-flutuante').getBoundingClientRect();
    return {
      asideOculto: getComputedStyle(document.querySelector('aside')).display === 'none',
      tituloEsquerda: Math.round(titulo.left), botaoDireita: Math.round(botao.right),
      tituloSemSobreposicao: titulo.left >= botao.right + 4,
      preferenciaSalva: localStorage.getItem('barra-lateral-recolhida') === '1',
    };
  })()`);
  await print('print-barra-recolhida.png');
  await js(`document.getElementById('btn-barra-flutuante').click();`);
  await esperar(700);
  teste.barraExpandida = await js(`(() => ({
    asideVisivel: getComputedStyle(document.querySelector('aside')).display !== 'none',
    preferenciaSalva: localStorage.getItem('barra-lateral-recolhida') === '0' }))()`);

  /* Painel fixo em vários tamanhos: sem rolagem, preenche a tela. */
  teste.painelTamanhos = {};
  for (const [w, h] of [[1920, 1080], [1366, 768], [1280, 720], [920, 600], [800, 500], [640, 400]]) {
    win.setSize(w, h);
    await esperar(1000);
    teste.painelTamanhos[w + 'x' + h] = await js(`(() => {
      const main = document.getElementById('conteudo');
      const grade = document.getElementById('painel-fixo');
      const r = grade.getBoundingClientRect();
      return { escala: Number(grade.dataset.escala), zoom: grade.style.zoom,
        gradeBottom: Math.round(r.bottom), janelaAltura: window.innerHeight,
        buracoEmbaixoPx: Math.round(window.innerHeight - r.bottom),
        semRolagem: main.scrollHeight <= main.clientHeight + 1,
        overflow: getComputedStyle(main).overflowY };
    })()`);
    await print(`print-painel-${w}x${h}.png`);
  }
  win.setSize(1920, 1080);
  await esperar(500);
  win.setFullScreen(true);
  await esperar(1200);
  teste.painelTelaCheia = await js(`(() => {
    const main = document.getElementById('conteudo');
    const grade = document.getElementById('painel-fixo');
    const r = grade.getBoundingClientRect();
    return { escala: Number(grade.dataset.escala),
      gradeBottom: Math.round(r.bottom), janelaAltura: window.innerHeight,
      buracoEmbaixoPx: Math.round(window.innerHeight - r.bottom),
      semRolagem: main.scrollHeight <= main.clientHeight + 1 };
  })()`);
  await print('print-painel-tela-cheia.png');
  win.setFullScreen(false);
  await esperar(600);

  /* Consumo com o painel aberto. */
  win.setSize(1920, 1080);
  await esperar(1000);
  const cpuAntes = process.cpuUsage();
  const inicioConsumo = Date.now();
  await esperar(process.env.PC_ANALYZER_RAPIDO ? 3000 : 60000);
  const cpuDepois = process.cpuUsage(cpuAntes);
  const segundos = (Date.now() - inicioConsumo) / 1000;
  const metricasApp = app.getAppMetrics();
  teste.consumo = {
    segundos: Math.round(segundos),
    cpuProcessoPrincipalPctDeUmNucleo:
      +(((cpuDepois.user + cpuDepois.system) / 1e6) / segundos * 100).toFixed(2),
    processos: metricasApp.map((m) => ({
      tipo: m.type,
      cpuPct: m.cpu ? +m.cpu.percentCPUUsage.toFixed(2) : null,
      memoriaMB: m.memory ? Math.round(m.memory.workingSetSize / 1024) : null,
    })),
    memoriaTotalMB: Math.round(metricasApp.reduce(
      (s, m) => s + (m.memory ? m.memory.workingSetSize : 0), 0) / 1024),
  };

  fs.writeFileSync(path.join(pasta, 'teste-auditoria-v200.json'),
    JSON.stringify(teste, null, 2));
  ctx.sair();
  app.quit();
};
