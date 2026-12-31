'use strict';
/* Suavização de métricas ao vivo (v2.0.1).
   Amostra crua de 1 segundo oscila por natureza (RAM, temperatura) ou
   pega o pico da própria coleta. Mediana de poucas amostras tira o
   tremido sem esconder mudança de verdade nem deixar o painel lento. */
function criarMediana(maxAmostras = 5) {
  const limite = Math.max(1, Math.floor(Number(maxAmostras)) || 1);
  let valores = [];
  return {
    registrar(valor) {
      const v = Number(valor);
      if (!Number.isFinite(v)) return null;
      valores.push(v);
      if (valores.length > limite) valores.shift();
      const ordenados = [...valores].sort((a, b) => a - b);
      const meio = Math.floor(ordenados.length / 2);
      return ordenados.length % 2
        ? ordenados[meio]
        : (ordenados[meio - 1] + ordenados[meio]) / 2;
    },
    reiniciar() { valores = []; },
  };
}

/* Média móvel exponencial: reage rápido a mudança real, mas um pico
   isolado de uma amostra só não vira o número da tela. */
function criarMediaMovel(pesoNovo = 0.6) {
  const peso = Math.min(1, Math.max(0, Number(pesoNovo) || 0));
  let atual = null;
  return {
    registrar(valor) {
      const v = Number(valor);
      if (!Number.isFinite(v)) return atual;
      atual = atual === null ? v : atual + peso * (v - atual);
      return atual;
    },
    reiniciar() { atual = null; },
  };
}

module.exports = { criarMediana, criarMediaMovel };
