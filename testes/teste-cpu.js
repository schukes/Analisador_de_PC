'use strict';
/* Testes da medição de CPU (v2.0.1) com dados simulados.
   Rodar: node testes/teste-cpu.js */
const assert = require('assert');
const { criarMedidorCpu } = require('../src/cpu-uso');

const cpu = (user, sys, idle, irq = 0) => ({ times: { user, nice: 0, sys, idle, irq } });
let passaram = 0;
function confere(nome, fn) { fn(); passaram++; console.log('ok -', nome); }

/* O defeito relatado: núcleo estacionado/dormindo — em 1 s real ele
   trabalhou 10 ms e o contador de ocioso quase não avançou (2 ms).
   O cálculo antigo (ocupado / avanço dos contadores) dava ~83-100%;
   o novo (ocupado / tempo real) tem que dar ~1%. */
confere('nucleo estacionado nao crava em 100%', () => {
  const m = criarMedidorCpu({ janelaMs: 3000 });
  assert.strictEqual(m.registrar([cpu(1000, 500, 100000)], 0), null);
  const r = m.registrar([cpu(1008, 502, 100002)], 1000);
  assert.strictEqual(r.porNucleo[0], 1);
  assert.strictEqual(r.media, 1);
});

/* Print do Tiago com o Gerenciador aberto: uso leve, total ~28%.
   12 núcleos com 280 ms ocupados em 1 s cada = 28% em todos. */
confere('uso leve bate com o total esperado (28%)', () => {
  const m = criarMedidorCpu({ janelaMs: 3000 });
  const base = Array.from({ length: 12 }, () => cpu(5000, 2000, 200000));
  m.registrar(base, 0);
  const depois = base.map((c) => cpu(c.times.user + 200, c.times.sys + 80, c.times.idle + 720));
  const r = m.registrar(depois, 1000);
  assert.strictEqual(r.media, 28);
  assert.ok(r.porNucleo.every((v) => v === 28));
});

/* Carga real alta continua aparecendo alta: 950 ms ocupados em 1 s. */
confere('carga real alta continua alta (95%)', () => {
  const m = criarMedidorCpu({ janelaMs: 3000 });
  m.registrar([cpu(0, 0, 0)], 0);
  const r = m.registrar([cpu(700, 250, 50)], 1000);
  assert.strictEqual(r.media, 95);
});

/* Janela de 3 s dilui o pico da própria coleta: 1 s a 90% e 2 s a
   10% não pode mostrar 90% nem disparar alerta de CPU alta. */
confere('janela de 3s dilui pico de 1s da coleta', () => {
  const m = criarMedidorCpu({ janelaMs: 3000 });
  m.registrar([cpu(0, 0, 0)], 0);
  m.registrar([cpu(900, 0, 100)], 1000);
  m.registrar([cpu(1000, 0, 1000)], 2000);
  const r = m.registrar([cpu(1100, 0, 1900)], 3000);
  assert.strictEqual(r.media, 37); // 1100 ms ocupados em 3000 ms
  assert.ok(r.media < 90);
});

/* Depois da janela, amostras velhas saem: uso que caiu aparece baixo. */
confere('amostra velha sai da janela', () => {
  const m = criarMedidorCpu({ janelaMs: 3000 });
  m.registrar([cpu(0, 0, 0)], 0);
  m.registrar([cpu(1000, 0, 0)], 1000);
  m.registrar([cpu(1100, 0, 900)], 2000);
  m.registrar([cpu(1200, 0, 1800)], 3000);
  const r = m.registrar([cpu(1300, 0, 2700)], 4000);
  assert.strictEqual(r.media, 10); // só os últimos 3 s contam
});

/* Contador reiniciado / número de núcleos mudou: recomeça sem inventar. */
confere('contador reiniciado recomeca a janela', () => {
  const m = criarMedidorCpu({ janelaMs: 3000 });
  m.registrar([cpu(5000, 0, 5000)], 0);
  assert.strictEqual(m.registrar([cpu(10, 0, 10)], 1000), null);
  const r = m.registrar([cpu(110, 0, 910)], 2000);
  assert.strictEqual(r.media, 10);
});

/* Entrada inválida não quebra nem inventa número. */
confere('entrada invalida retorna null', () => {
  const m = criarMedidorCpu();
  assert.strictEqual(m.registrar([], 0), null);
  assert.strictEqual(m.registrar(null, 0), null);
  assert.strictEqual(m.registrar([cpu(0, 0, 0)], NaN), null);
});


/* ===== v2.0.2: contador do Windows (PercentProcessorUtility) ===== */
const { validarLeituraCpuWindows, criarSuavizadorCpuWindows } =
  require('../src/cpu-windows');

// Alvo do teste real: uso leve com o Gerenciador fechado tem que
// ficar na casa dos ~20-30% total, nenhum nucleo cravado (antes:
// total 89%, nucleos 100/82/100/76/100/60/100/70/100/100/100/100).
confere('contador do Windows em uso leve: total ~28, sem nucleo cravado', () => {
  const leitura = validarLeituraCpuWindows(
    { total: 28, nucleos: [14, 16, 31, 24, 13, 12, 20, 9, 28, 19, 5, 8] }, 12);
  assert.strictEqual(leitura.media, 28);
  assert.ok(Math.max(...leitura.porNucleo) <= 31);
});

confere('utilidade acima de 100 em turbo e limitada como no Gerenciador', () => {
  const leitura = validarLeituraCpuWindows(
    { total: 113, nucleos: [128, 105] }, 2);
  assert.strictEqual(leitura.media, 100); assert.deepStrictEqual(leitura.porNucleo, [100, 100]);
});

confere('leitura invalida e descartada (contagem divergente nao, v2.0.4)', () => {
  assert.strictEqual(validarLeituraCpuWindows(null, 12), null);
  assert.ok(validarLeituraCpuWindows({ total: 10, nucleos: [1, 2] }, 12));
  assert.strictEqual(validarLeituraCpuWindows(
    { total: 10, nucleos: Array(12).fill('x') }, 12), null);
});

confere('mediana de 3 tira o pico da propria coleta, mantem carga real', () => {
  const s = criarSuavizadorCpuWindows();
  const leve = { media: 25, porNucleo: [20, 30] };
  s.registrar(leve);
  const comPico = s.registrar({ media: 90, porNucleo: [100, 95] });
  assert.ok(comPico.media <= 90 && comPico.porNucleo[0] <= 100);
  const depois = s.registrar(leve);
  assert.strictEqual(depois.media, 25);
  assert.deepStrictEqual(depois.porNucleo, [20, 30]);
  // Carga sustentada aparece: duas amostras altas seguidas valem.
  s.registrar({ media: 95, porNucleo: [98, 92] });
  const sustentada = s.registrar({ media: 96, porNucleo: [99, 93] });
  assert.strictEqual(sustentada.media, 95);
});



confere('memoria disponivel do contador vira bytes; invalida vira null', () => {
  // Alvo do print real: total 31,9 GB, Gerenciador 11,6 GB em uso
  // (36%) => disponivel ~20,3 GB = 20787 MB.
  const leitura = validarLeituraCpuWindows(
    { total: 13, nucleos: Array(12).fill(10), memoriaDisponivelMB: 20787 }, 12);
  const usadaGB = 31.9 - leitura.memoriaDisponivelBytes / 1073741824;
  assert.ok(Math.abs(usadaGB - 11.6) < 0.15, `usada ${usadaGB}`);
  const semMemoria = validarLeituraCpuWindows(
    { total: 13, nucleos: Array(12).fill(10) }, 12);
  assert.strictEqual(semMemoria.memoriaDisponivelBytes, null);
});

console.log(`
${passaram} testes de CPU passaram.`);

/* ===== v2.0.4: fonte declarada e contagem divergente nao descarta ===== */
confere('leitura declara fonte de CPU e RAM', () => {
  const l = validarLeituraCpuWindows({ total: 13, nucleos: [10, 16],
    fonteCpu: 'contadores do Windows', fonteRam: 'contador do Windows',
    memoriaDisponivelMB: 20787 }, 2);
  assert.strictEqual(l.fonteCpu, 'contadores do Windows');
  // v2.0.8: a fonte de RAM declara qual contador (aqui so veio
  // AvailableMBytes, sem as listas).
  assert.strictEqual(l.fonteRam, 'contador do Windows (AvailableMBytes)');
  assert.strictEqual(l.media, 13);
});
confere('contagem de nucleos divergente nao descarta a leitura', () => {
  const l = validarLeituraCpuWindows({ total: 13, nucleos: [10, 16, 12] }, 12);
  assert.ok(l);
  assert.strictEqual(l.porNucleo.length, 3);
});
confere('sem fonte declarada, fonte fica null (degradado)', () => {
  const l = validarLeituraCpuWindows({ total: 20, nucleos: [20] }, 1);
  assert.strictEqual(l.fonteCpu, null);
  assert.strictEqual(l.fonteRam, null);
});

console.log(`\n${passaram} testes de CPU passaram.`);
