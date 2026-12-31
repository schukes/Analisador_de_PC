'use strict';
/* Medição de uso do processador (total e por núcleo lógico).

   Correção da v2.0.1: a versão anterior dividia o tempo ocupado pelo
   avanço dos contadores do sistema (ocupado + ocioso). Em núcleos que
   o Windows estaciona/dorme para economizar energia, o contador de
   tempo ocioso pode quase não avançar; aí poucos milissegundos de
   trabalho divididos por um total minúsculo viravam "100%" em uso
   leve — foi o que apareceu em teste real: vários núcleos cravados
   em 100% com o Gerenciador de Tarefas fechado e valores normais com
   ele aberto (aberto, ele mantém os núcleos acordados).

   Agora o denominador é o tempo real decorrido entre as amostras,
   como no cálculo clássico de tempo de processador: um núcleo só
   chega a 100% se ficou ocupado durante praticamente toda a janela.
   A janela de ~3 segundos também dilui o pico da própria coleta
   periódica do programa, em vez de mostrar o instante dela. */
function tempoOcupado(cpu) {
  const t = (cpu && cpu.times) || {};
  const numero = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  return numero(t.user) + numero(t.nice) + numero(t.sys) + numero(t.irq);
}

function criarMedidorCpu(opcoes = {}) {
  const janelaMs = Number.isFinite(Number(opcoes.janelaMs)) && Number(opcoes.janelaMs) > 0
    ? Number(opcoes.janelaMs) : 3000;
  let amostras = [];

  function reiniciar() { amostras = []; }

  /* Recebe a lista de os.cpus() e o instante (ms). Retorna
     { media, porNucleo } em porcentagens inteiras, ou null enquanto
     ainda não há janela suficiente para medir. */
  function registrar(cpus, agoraMs) {
    if (!Array.isArray(cpus) || !cpus.length || !Number.isFinite(Number(agoraMs))) {
      reiniciar();
      return null;
    }
    const agora = Number(agoraMs);
    const ocupado = cpus.map(tempoOcupado);
    const ultima = amostras[amostras.length - 1];
    if (ultima && (ultima.ocupado.length !== ocupado.length || agora <= ultima.quando
      || ocupado.some((v, i) => v < ultima.ocupado[i]))) {
      // Contagem de núcleos mudou, relógio andou para trás ou contador
      // reiniciou: descarta o histórico e começa a janela de novo.
      amostras = [{ quando: agora, ocupado }];
      return null;
    }
    amostras.push({ quando: agora, ocupado });
    // Mantém só a janela de medição (a amostra mais antiga dentro dela
    // é a base da comparação).
    amostras = amostras.filter((a) => agora - a.quando <= janelaMs);
    const base = amostras[0];
    const decorrido = agora - base.quando;
    if (!base || decorrido < 500) return null;
    const porNucleo = ocupado.map((v, i) => {
      const pct = 100 * (v - base.ocupado[i]) / decorrido;
      return Math.max(0, Math.min(100, Math.round(pct)));
    });
    const media = Math.round(porNucleo.reduce((s, v) => s + v, 0) / porNucleo.length);
    return { media, porNucleo };
  }

  return { registrar, reiniciar };
}

module.exports = { criarMedidorCpu, tempoOcupado };
