'use strict';
/* Testes da suavização das métricas ao vivo (v2.0.1): GPU e
   temperatura. A RAM saiu da mediana na v2.0.8 (segurava valor
   velho/alto e misturava a reserva com o contador; ver
   base-teste-coletor.js). Rodar: node testes/teste-metricas.js */
const assert = require('assert');
const { criarMediana, criarMediaMovel } = require('../src/suavizacao');
let passaram = 0;
function confere(nome, fn) { fn(); passaram++; console.log('ok -', nome); }

/* Oscilacao pequena a cada segundo (36,37,36,38,36): a mediana
   (hoje so da temperatura) segura o tremido sem esconder a faixa. */
confere('mediana segura oscilacao pequena', () => {
  const m = criarMediana(5);
  const saidas = [36, 37, 36, 38, 36].map((v) => m.registrar(v));
  assert.strictEqual(saidas[4], 36);
  assert.ok(saidas.every((v) => v >= 36 && v <= 37));
});

/* Mudança de verdade (abriu programa pesado: 36 -> 60) aparece em
   poucos segundos, não fica mascarada. */
confere('mediana mostra mudanca real em poucos segundos', () => {
  const m = criarMediana(5);
  [36, 36, 36, 36, 36].forEach((v) => m.registrar(v));
  m.registrar(60); m.registrar(60);
  assert.strictEqual(m.registrar(60), 60);
});

/* Pico isolado de GPU (uma amostra a 100 no meio de 10) não vira o
   número da tela; carga sustentada sobe rápido. */
confere('media movel da GPU dilui pico isolado', () => {
  const g = criarMediaMovel(0.6);
  g.registrar(10); g.registrar(10);
  const pico = g.registrar(100);
  assert.ok(pico < 70, 'pico isolado nao crava: ' + pico);
  assert.ok(g.registrar(10) < 40, 'volta rapido ao normal');
});
confere('media movel da GPU acompanha carga sustentada', () => {
  const g = criarMediaMovel(0.6);
  g.registrar(10);
  let v = 0;
  for (let i = 0; i < 4; i++) v = g.registrar(95);
  assert.ok(v > 90, 'carga real aparece: ' + v);
});

/* Temperatura com uma leitura estranha no meio não pula na tela. */
confere('mediana da temperatura ignora leitura estranha', () => {
  const t = criarMediana(3);
  t.registrar(55); t.registrar(90);
  assert.strictEqual(t.registrar(56), 56);
});

/* Valor inválido não quebra nem inventa. */
confere('valor invalido nao quebra', () => {
  const m = criarMediana(5);
  assert.strictEqual(m.registrar(NaN), null);
  assert.strictEqual(m.registrar(50), 50);
  const g = criarMediaMovel(0.6);
  assert.strictEqual(g.registrar('x'), null);
  assert.strictEqual(g.registrar(30), 30);
});

console.log(`\n${passaram} testes de metricas passaram.`);
