'use strict';
/* Testes do diagnóstico inteligente (módulo puro, sem Electron).
   Rodar: node testes/teste-diagnostico.js */
const assert = require('assert');
const {
  diagnosticar, calcularNotaSaude, gerarRelatorio, gerarRelatorioTexto,
  gerarRelatorioHtml, gerarRelatorioJson, escaparHtml, GRAVIDADES,
} = require('../src/diagnostico-inteligente');

let passaram = 0;
function confere(nome, fn) { fn(); passaram++; console.log('ok -', nome); }
const AGORA = new Date('2026-12-31T12:00:00');
const nomes = (r) => r.diagnosticos.map((d) => d.nome);
const tem = (r, trecho) => nomes(r).some((n) => n.toLowerCase().includes(trecho));
const gravidadeDe = (r, trecho) => {
  const d = r.diagnosticos.find((x) => x.nome.toLowerCase().includes(trecho));
  return d && d.gravidade;
};

/* ===== Fixture: PC saudável no formato atual da coleta ===== */
const pcSaudavel = {
  coletadoEm: '2026-12-31 11:55:00',
  sistema: {
    windows: 'Windows 11 Pro', build: '26100', arquitetura: 'x64',
    fabricantePc: 'Fabricante Exemplo', modeloPc: 'Modelo Exemplo',
    placaMaeFabricante: 'Placa Exemplo', placaMaeModelo: 'B550 Exemplo',
    defender: {
      ativo: true, tempoReal: true, passivo: false,
      assinaturas: '2026-12-30', ultimaVerificacaoRapida: '2026-12-28',
    },
    firewall: { ativo: true, dominio: true, privado: true, publico: true },
    ultimaAtualizacao: { codigo: 'KB5000000', data: '2026-12-15' },
    eventosCriticos: 0, telasAzuis: 0,
  },
  processador: {
    nome: 'Processador Exemplo 6 núcleos', nucleos: 6, threads: 12,
    clockMaxMHz: 4400, temperaturaC: 55, throttling: false,
  },
  memoria: {
    totalGB: 32, livreGB: 20, slots: 4,
    modulos: [{ capacidadeGB: 16 }, { capacidadeGB: 16 }],
  },
  gpus: [{
    nome: 'Placa de Vídeo Exemplo', fabricante: 'Exemplo', vramGB: 8,
    driver: '1.2.3', dataDriver: '2026-11-01', temperaturaC: 62,
  }],
  armazenamento: {
    discosFisicos: [{
      nome: 'SSD Exemplo 1 TB', tipo: 'SSD', barramento: 'NVMe',
      tamanhoGB: 1000, saude: 'Healthy', statusOperacional: 'OK',
      setoresRealocados: 0, setoresPendentes: 0, vidaUtilRestantePct: 92,
      temperaturaC: 40,
    }],
    unidades: [{ letra: 'C:', totalGB: 1000, livreGB: 450 }],
  },
  rede: [{
    nome: 'Ethernet', descricao: 'Adaptador Exemplo', estado: 'Conectado',
    conectado: true, ip: '192.168.0.10', gateway: '192.168.0.1',
    dns: ['192.168.0.1'], driver: '2.0', dataDriver: '2025-06-01',
  }],
  bateria: {
    nome: 'Bateria Exemplo', cargaPct: 90, estado: 'Carregando',
    capacidadeAtualMWh: 48000, capacidadeProjetoMWh: 50000, ciclos: 120,
  },
  dispositivosProblema: [],
  processos: {
    total: 180,
    topMemoria: [{ nome: 'navegador', instancias: 8, memoriaMB: 1800 }],
    topCpu: [{ nome: 'navegador', instancias: 8, cpuSegundos: 7200 }],
  },
};

confere('PC saudável: nenhum diagnóstico de defeito e nota 100', () => {
  const r = diagnosticar(pcSaudavel, { agora: AGORA });
  assert.deepStrictEqual(r.diagnosticos, []);
  assert.strictEqual(r.notaSaude, 100);
  assert.strictEqual(r.cobertura.dadosSuficientes, true);
  assert.match(r.resumo, /Nenhum problema/);
});

/* ===== Fixture: PC com problemas no formato novo por área ===== */
const pcComProblemas = {
  hardware: {
    cpu: { nome: 'CPU Quente Exemplo', temperaturaC: 97, throttling: true },
    gpu: [{ nome: 'GPU Quente Exemplo', temperaturaC: 93, dataDriver: '2021-01-01' }],
    memoria: { totalGB: 4, usadaGB: 3.9 },
    discos: [{
      nome: 'SSD Gasto Exemplo', tipo: 'SSD', barramento: 'SATA',
      tamanhoGB: 240, saude: 'Warning', setoresRealocados: 25,
      setoresPendentes: 3, vidaUtilRestantePct: 8,
    }],
    unidades: [{ letra: 'C:', totalGB: 240, livreGB: 6 }],
    bateria: {
      nome: 'Bateria Velha', cargaPct: 55,
      capacidadeAtualMWh: 18000, capacidadeProjetoMWh: 50000, ciclos: 1400,
    },
  },
  windows: {
    versao: 'Windows 11', defender: { ativo: false, tempoReal: false },
    firewall: { dominio: false, privado: false, publico: false },
    ultimaAtualizacao: { codigo: 'KB4000000', data: '2026-06-01' },
    eventosCriticos: 14, telasAzuis: 4, ultimoErroTelaAzul: 'DRIVER_IRQL_NOT_LESS_OR_EQUAL',
    drivers: [{ nome: 'Dispositivo Quebrado', codigoErro: 43 }],
  },
  rede: {
    adaptadores: [{
      nome: 'Wi-Fi', conectado: true, ip: '192.168.1.20',
      gateway: '', dns: [], dataDriver: '2019-01-01',
    }],
  },
  metricas: {
    cpuPct: 88, ramPct: 97,
    processos: [{ nome: 'programa-pesado', cpuPct: 85, memoriaMB: 2600 }],
  },
};

confere('PC com problemas: cobre todas as regras pedidas', () => {
  const r = diagnosticar(pcComProblemas, { agora: AGORA });
  const esperado = [
    'temperatura do processador', 'throttling', 'temperatura da placa de vídeo',
    'saúde comprometida', 'setores realocados', 'setores pendentes', 'vida útil',
    'quase cheia', 'memória ram', 'driver de vídeo antigo',
    'dispositivo com erro', 'defender desligada', 'firewall',
    'sem atualização', 'telas azuis', 'eventos críticos',
    'sem gateway', 'sem servidor dns', 'bateria desgastada',
    'processo consumindo',
  ];
  esperado.forEach((trecho) => assert.ok(tem(r, trecho),
    `faltou diagnóstico: ${trecho}\nveio: ${nomes(r).join(' | ')}`));
  assert.strictEqual(gravidadeDe(r, 'temperatura do processador'), 'critico');
  assert.strictEqual(gravidadeDe(r, 'defender'), 'critico');
  assert.ok(r.notaSaude < 50, `nota deveria ser baixa, veio ${r.notaSaude}`);
  // Formato de cada diagnóstico conforme o contrato.
  r.diagnosticos.forEach((d) => {
    assert.deepStrictEqual(Object.keys(d).sort(), [
      'causaProvavel', 'componente', 'confianca', 'evidencias',
      'gravidade', 'nome', 'recomendacao',
    ]);
    assert.ok(GRAVIDADES.includes(d.gravidade), d.gravidade);
    assert.ok(['baixa', 'media', 'alta'].includes(d.confianca), d.confianca);
    assert.ok(Array.isArray(d.evidencias) && d.evidencias.length >= 1, d.nome);
    assert.ok(d.causaProvavel && d.recomendacao, d.nome);
  });
  // Ordenado da maior gravidade para a menor.
  assert.strictEqual(r.diagnosticos[0].gravidade, 'critico');
});

confere('nota não empilha o mesmo fato (temp+throttling, SMART, tela azul+eventos)', () => {
  const r = diagnosticar(pcComProblemas, { agora: AGORA });
  const grupos = r.penalidades.map((p) => p.grupo);
  assert.strictEqual(new Set(grupos).size, grupos.length);
  assert.strictEqual(grupos.filter((g) => g === 'termico-cpu').length, 1);
  assert.strictEqual(grupos.filter((g) => g === 'disco-0').length, 1);
  assert.strictEqual(grupos.filter((g) => g === 'eventos').length, 1);
  assert.strictEqual(grupos.filter((g) => g === 'memoria').length, 1);
  // Nota confere com a soma das penalidades (uma por fato).
  const soma = r.penalidades.reduce((s, p) => s + p.pontos, 0);
  assert.strictEqual(r.notaSaude, Math.max(0, 100 - soma));
  // E a função solta, só com a lista, não empilha duplicado idêntico.
  const duplicado = [r.diagnosticos[0], r.diagnosticos[0], r.diagnosticos[0]];
  assert.strictEqual(calcularNotaSaude(duplicado), 75); // 1 crítico = -25
  assert.strictEqual(calcularNotaSaude([]), 100);
  assert.strictEqual(calcularNotaSaude(null), 100);
});

/* ===== Dados ausentes: não inventa defeito ===== */
confere('coleta vazia: sem diagnóstico, nota declarada insuficiente', () => {
  [null, undefined, {}, { hardware: {} }, 'lixo', 42].forEach((entrada) => {
    const r = diagnosticar(entrada, { agora: AGORA });
    assert.deepStrictEqual(r.diagnosticos, []);
    assert.strictEqual(r.cobertura.dadosSuficientes, false);
    assert.match(r.resumo, /insuficientes/i);
  });
});

confere('campo ausente não vira defeito (sem gateway/DNS/temp/SMART na coleta)', () => {
  const r = diagnosticar({
    // Adaptador conectado mas a coleta nem traz gateway/dns: não inventa.
    rede: [{ nome: 'Ethernet', conectado: true, ip: '192.168.0.5' }],
    // Adaptador desconectado com gateway vazio: também não é defeito.
    hardware: {
      discos: [{ nome: 'SSD Sem SMART', tipo: 'SSD' }],
      unidades: [{ letra: 'D:' }], // sem tamanhos: sem alerta de espaço
    },
    processos: { topCpu: [{ nome: 'antigo', cpuSegundos: 99999 }] },
  }, { agora: AGORA });
  assert.deepStrictEqual(r.diagnosticos, [],
    `não deveria inventar: ${nomes(r).join(' | ')}`);
  const r2 = diagnosticar({
    rede: [{ nome: 'Wi-Fi', conectado: false, gateway: '', dns: [] }],
  }, { agora: AGORA });
  assert.deepStrictEqual(r2.diagnosticos, []);
});

confere('valores inválidos são ignorados, não viram número inventado', () => {
  const r = diagnosticar({
    sensores: { temperaturaCpuC: 'quente', throttlingCpu: 'talvez' },
    hardware: { memoria: { totalGB: '', usadaGB: null },
      unidades: [{ letra: 'C:', totalGB: 0, livreGB: 0 }] },
    windows: { telasAzuis: 'muitas', defender: { ativo: 'não sei' } },
  }, { agora: AGORA });
  assert.deepStrictEqual(r.diagnosticos, [],
    `não deveria inventar: ${nomes(r).join(' | ')}`);
});

confere('Defender passivo (outro antivírus) não é defeito', () => {
  const r = diagnosticar({
    windows: { defender: { ativo: false, tempoReal: false, passivo: true } },
  }, { agora: AGORA });
  assert.ok(!tem(r, 'defender'));
});

confere('problemas existentes entram normalizados, sem duplicar o mesmo fato', () => {
  const r = diagnosticar({
    ...pcSaudavel,
    problemas: [
      { gravidade: 'atencao', titulo: 'Programas demais na inicialização',
        explicacao: '18 programas abrem com o Windows.',
        sugestao: 'Desative o desnecessário.' },
      { gravidade: 'info', titulo: 'Plano de energia em economia' },
      { titulo: '' }, // sem nome: ignorado
    ],
  }, { agora: AGORA });
  assert.strictEqual(r.diagnosticos.length, 2);
  assert.strictEqual(gravidadeDe(r, 'inicialização'), 'medio'); // atencao -> medio
  assert.strictEqual(gravidadeDe(r, 'plano de energia'), 'informativo'); // info -> informativo
  assert.strictEqual(r.notaSaude, 100 - 8); // informativo não desconta
});

/* ===== Relatórios ===== */
const SECOES = ['Identificação', 'Resumo', 'Hardware', 'Windows', 'Temperaturas',
  'Discos', 'Memória', 'Rede', 'Problemas', 'Recomendações', 'Data e hora'];

confere('relatório em texto tem todas as seções em português', () => {
  const txt = gerarRelatorioTexto(pcComProblemas, { agora: AGORA });
  SECOES.forEach((s) => assert.ok(txt.includes(s), `faltou seção ${s}`));
  assert.ok(txt.includes('31/12/2026 12:00:00'));
  assert.match(txt, /Nota de saúde: \d+\/100/);
  assert.ok(txt.includes('Causa provável:'));
  assert.ok(txt.includes('Recomendação:'));
  const txtSaudavel = gerarRelatorioTexto(pcSaudavel, { agora: AGORA });
  assert.ok(txtSaudavel.includes('Nenhum problema encontrado'));
  assert.ok(txtSaudavel.includes('Nota de saúde: 100/100'));
});

confere('relatório HTML escapa conteúdo da coleta (sem injeção)', () => {
  const malicioso = {
    sistema: {
      fabricantePc: '<script>alert(1)</script>',
      modeloPc: '"><img src=x onerror=alert(2)>',
    },
    processador: { nome: '<b>CPU</b> & "aspas"', temperaturaC: 99 },
    problemas: [{ gravidade: 'critico', titulo: '<script>alert(3)</script>',
      explicacao: '<iframe src=x>', sugestao: 'a & b' }],
  };
  const html = gerarRelatorioHtml(malicioso, { agora: AGORA });
  assert.ok(!html.includes('<script>alert'), 'script não escapado');
  assert.ok(!html.includes('<img src=x'), 'img não escapada');
  assert.ok(!html.includes('<iframe'), 'iframe não escapado');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&amp;'));
  SECOES.forEach((s) => assert.ok(html.includes(s), `faltou seção ${s}`));
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('lang="pt-BR"'));
  assert.strictEqual(escaparHtml('<a href="x">\'&\'</a>'),
    '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});

confere('relatório JSON é válido e carrega nota, problemas e seções', () => {
  const obj = JSON.parse(gerarRelatorioJson(pcComProblemas, { agora: AGORA }));
  assert.strictEqual(obj.relatorio, 'diagnostico-analisador-de-pc');
  assert.ok(Number.isInteger(obj.notaSaude) && obj.notaSaude >= 0
    && obj.notaSaude <= 100);
  assert.ok(Array.isArray(obj.problemas) && obj.problemas.length > 5);
  assert.ok(Array.isArray(obj.recomendacoes) && obj.recomendacoes.length > 0);
  ['identificacao', 'resumo', 'hardware', 'windows', 'temperaturas',
    'discos', 'memoria', 'rede', 'dataHora'].forEach((chave) => {
    assert.ok(chave in obj, `faltou ${chave} no JSON`);
  });
  assert.strictEqual(obj.dataHora, '31/12/2026 12:00:00');
  // Dispatcher por formato.
  assert.strictEqual(gerarRelatorio(pcSaudavel, 'json', { agora: AGORA }),
    gerarRelatorioJson(pcSaudavel, { agora: AGORA }));
  assert.ok(gerarRelatorio(pcSaudavel, 'html', { agora: AGORA })
    .startsWith('<!DOCTYPE html>'));
  assert.ok(gerarRelatorio(pcSaudavel, 'texto', { agora: AGORA })
    .includes('RELATÓRIO DE DIAGNÓSTICO'));
});

confere('relatório com dados ausentes declara a falta, não finge saúde', () => {
  const txt = gerarRelatorioTexto({}, { agora: AGORA });
  assert.ok(txt.includes('Não disponível nesta coleta.'));
  assert.match(txt, /insuficientes/i);
  assert.ok(!txt.includes('Computador saudável'));
});

console.log(`\n${passaram} testes de diagnóstico passaram.`);
