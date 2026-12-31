'use strict';
/* Diagnóstico inteligente do Analisador de PC (módulo puro).

   Sem Electron, sem leitura de disco/rede e sem efeito colateral: recebe
   o objeto de coleta já pronto e devolve diagnósticos, nota de saúde e
   relatórios (texto, HTML e JSON). Dá para usar no processo principal,
   na interface (via cópia/bundle) e nos testes em Node puro.

   Regra central: sem evidência, sem diagnóstico de defeito. Campo
   ausente (undefined) nunca vira problema inventado — só entra
   diagnóstico quando a coleta traz o dado que o comprova. A cobertura
   devolvida diz quais áreas foram avaliadas e quais ficaram sem dados,
   para a nota não ser lida como "saudável" quando nada foi lido.

   Formatos de coleta aceitos (flexível, misturável):
   1) Formato novo, por área:
      { hardware: { cpu/processador, gpu/gpus, memoria/ram, discos,
                    unidades, bateria },
        windows:  { versao, defender, firewall, ultimaAtualizacao,
                    eventosCriticos, telasAzuis, drivers },
        rede:     { adaptadores: [...] } ou lista de adaptadores,
        sensores: { temperaturaCpuC, temperaturaGpuC, throttlingCpu }
                    ou lista [{ nome, tipo, temperaturaC }],
        metricas: { cpuPct, ramPct, ramUsadaGB, processos: [...] },
        problemas: [...] }  // diagnósticos/problemas já existentes
   2) Formato atual da coleta do programa (coletar.ps1/app.js):
      { sistema, processador, memoria, gpus,
        armazenamento: { discosFisicos, unidades }, rede: [...],
        bateria, dispositivosProblema, processos: { topMemoria, topCpu } }

   Cada diagnóstico: { nome, componente, gravidade, evidencias[],
   causaProvavel, recomendacao, confianca }
   gravidade: informativo | baixo | medio | alto | critico
   confianca: baixa | media | alta */

const GRAVIDADES = ['informativo', 'baixo', 'medio', 'alto', 'critico'];
const ORDEM_GRAVIDADE = { critico: 0, alto: 1, medio: 2, baixo: 3, informativo: 4 };
/* Penalidade por fato (grupo), não por diagnóstico: temperatura alta e
   throttling do mesmo processador, ou vários sinais SMART do mesmo
   disco, descontam uma vez só — vale a maior gravidade do grupo. */
const PENALIDADES = { critico: 25, alto: 15, medio: 8, baixo: 3, informativo: 0 };

/* ================= utilidades puras ================= */

function objeto(v) {
  return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
}
function lista(v) {
  if (Array.isArray(v)) return v.filter((i) => i && typeof i === 'object');
  if (v && typeof v === 'object') return [v];
  return [];
}
function texto(v) {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}
/* Número ou null. String vazia/null/undefined viram null (ausente),
   nunca 0 — 0 inventado criaria diagnóstico falso (ex.: 0% livre). */
function numero(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}
function primeiroNumero(...valores) {
  for (const v of valores) {
    const n = numero(v);
    if (n !== null) return n;
  }
  return null;
}
function primeiroTexto(...valores) {
  for (const v of valores) {
    const t = texto(v);
    if (t) return t;
  }
  return null;
}
function booleano(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    if (/^(sim|true|ativo|ativado|ligado|on)$/i.test(v.trim())) return true;
    if (/^(nao|não|false|inativo|desativado|desligado|off)$/i.test(v.trim())) return false;
  }
  return null;
}
function temCampo(obj, ...nomes) {
  return nomes.some((n) => obj && Object.prototype.hasOwnProperty.call(obj, n)
    && obj[n] !== undefined);
}
function formatarNumero(n, casas = 0) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return null;
  return Number(n).toFixed(casas).replace('.', ',');
}
function escaparHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
function semAcento(s) {
  return String(s ?? '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}
function dataValida(v) {
  if (!v) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  const d = new Date(String(v).replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d;
}
function idadeDias(v, agora) {
  const d = dataValida(v);
  if (!d) return null;
  return Math.floor((agora.getTime() - d.getTime()) / 86400000);
}
function dataHoraBr(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} `
    + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function dataBr(v) {
  const d = dataValida(v);
  if (!d) return texto(v);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
}

/* ================= normalização da coleta =================
   Junta os dois formatos num modelo interno só. Tudo que não veio na
   coleta fica null/lista vazia — a normalização não inventa valor. */
function normalizarColeta(coleta) {
  const c = objeto(coleta);
  const hw = objeto(c.hardware);
  const win = objeto(c.windows);
  const sis = { ...objeto(c.sistema), ...win };
  const sensores = objeto(c.sensores);
  const metricas = objeto(c.metricas);
  const cpuBruta = { ...objeto(c.processador), ...objeto(hw.cpu), ...objeto(hw.processador) };
  const memBruta = { ...objeto(c.memoria), ...objeto(hw.memoria), ...objeto(hw.ram) };
  const arm = objeto(c.armazenamento);
  const bateriaBruta = (c.bateria && typeof c.bateria === 'object')
    ? c.bateria : (hw.bateria && typeof hw.bateria === 'object' ? hw.bateria : null);

  const gpus = lista(c.gpus).length ? lista(c.gpus)
    : lista(hw.gpus).length ? lista(hw.gpus) : lista(hw.gpu);
  const discos = lista(arm.discosFisicos).length ? lista(arm.discosFisicos)
    : lista(hw.discos).length ? lista(hw.discos) : lista(c.discos);
  const unidades = lista(arm.unidades).length ? lista(arm.unidades)
    : lista(hw.unidades).length ? lista(hw.unidades) : lista(c.unidades);
  const adaptadores = Array.isArray(c.rede) ? lista(c.rede)
    : lista(objeto(c.rede).adaptadores).length ? lista(objeto(c.rede).adaptadores)
      : lista(hw.rede);
  const processosBrutos = lista(metricas.processos).length ? lista(metricas.processos)
    : lista(c.processos && c.processos.topMemoria).concat(
      lista(c.processos && c.processos.topCpu).filter((p) => temCampo(p, 'cpuPct', 'usoCpuPct')));
  const drivers = lista(win.drivers).concat(lista(c.drivers), lista(hw.drivers));
  const dispositivosProblema = lista(c.dispositivosProblema)
    .concat(lista(win.dispositivosProblema), lista(hw.dispositivosProblema));

  const totalGB = primeiroNumero(memBruta.totalGB, memBruta.total, memBruta.capacidadeGB,
    metricas.ramTotalGB);
  let usadaGB = primeiroNumero(metricas.ramUsadaGB, memBruta.usadaGB, memBruta.usoGB);
  const livreGB = primeiroNumero(memBruta.livreGB, metricas.ramLivreGB);
  if (usadaGB === null && totalGB !== null && livreGB !== null) usadaGB = totalGB - livreGB;
  let usoPct = primeiroNumero(metricas.ramPct, memBruta.usoPct, memBruta.usoPercentual);
  if (usoPct === null && totalGB > 0 && usadaGB !== null) usoPct = 100 * usadaGB / totalGB;

  const defenderBruto = objeto(sis.defender);
  const firewallBruto = objeto(sis.firewall);
  const atualizacaoBruta = (sis.ultimaAtualizacao && typeof sis.ultimaAtualizacao === 'object')
    ? sis.ultimaAtualizacao : null;

  return {
    coletadoEm: primeiroTexto(c.coletadoEm, c.dataColeta, c.geradoEm),
    identificacao: {
      computador: primeiroTexto(c.computador, sis.nomeComputador, sis.computador,
        [sis.fabricantePc, sis.modeloPc].filter(Boolean).join(' ') || null),
      fabricantePc: primeiroTexto(sis.fabricantePc),
      modeloPc: primeiroTexto(sis.modeloPc),
      tipoPc: primeiroTexto(sis.tipoPc),
      placaMae: primeiroTexto(
        [sis.placaMaeFabricante, sis.placaMaeModelo].filter(Boolean).join(' ') || null),
      bios: primeiroTexto([sis.biosFabricante, sis.biosVersao].filter(Boolean).join(' ') || null),
    },
    windows: {
      versao: primeiroTexto(sis.versaoWindows, sis.windows, sis.versao, sis.nome),
      build: primeiroTexto(sis.build),
      arquitetura: primeiroTexto(sis.arquitetura),
      ultimoBoot: primeiroTexto(sis.ultimoBoot),
      planoEnergia: primeiroTexto(sis.planoEnergia),
      defender: Object.keys(defenderBruto).length ? {
        ativo: booleano(defenderBruto.ativo ?? defenderBruto.antivirusAtivo),
        tempoReal: booleano(defenderBruto.tempoReal ?? defenderBruto.protecaoTempoReal),
        passivo: booleano(defenderBruto.passivo) === true,
        assinaturas: primeiroTexto(defenderBruto.assinaturas,
          defenderBruto.assinaturasEm, defenderBruto.ultimaAtualizacaoAssinaturas),
        ultimaVerificacaoRapida: primeiroTexto(defenderBruto.ultimaVerificacaoRapida),
      } : null,
      firewall: Object.keys(firewallBruto).length || temCampo(sis, 'firewallAtivo') ? {
        ativo: booleano(firewallBruto.ativo ?? sis.firewallAtivo),
        dominio: booleano(firewallBruto.dominio),
        privado: booleano(firewallBruto.privado),
        publico: booleano(firewallBruto.publico),
      } : null,
      ultimaAtualizacao: atualizacaoBruta ? {
        codigo: primeiroTexto(atualizacaoBruta.codigo, atualizacaoBruta.kb),
        data: primeiroTexto(atualizacaoBruta.data, atualizacaoBruta.instaladaEm),
      } : (texto(sis.ultimaAtualizacao)
        ? { codigo: null, data: texto(sis.ultimaAtualizacao) } : null),
      atualizacoesPendentes: primeiroNumero(sis.atualizacoesPendentes,
        win.atualizacoesPendentes),
      reinicioPendente: booleano(sis.reinicioPendente ?? win.reinicioPendente),
      eventosCriticos: primeiroNumero(sis.eventosCriticos, win.eventosCriticos,
        objeto(sis.eventos).criticos, objeto(win.eventos).criticos),
      telasAzuis: primeiroNumero(sis.telasAzuis, win.telasAzuis, sis.telaAzul,
        objeto(sis.eventos).telasAzuis, objeto(win.eventos).telasAzuis),
      ultimoErroTelaAzul: primeiroTexto(sis.ultimoErroTelaAzul, win.ultimoErroTelaAzul),
    },
    cpu: {
      nome: primeiroTexto(cpuBruta.nome, cpuBruta.modelo),
      fabricante: primeiroTexto(cpuBruta.fabricante),
      nucleos: primeiroNumero(cpuBruta.nucleos),
      threads: primeiroNumero(cpuBruta.threads),
      clockAtualMHz: primeiroNumero(cpuBruta.clockAtualMHz),
      clockMaxMHz: primeiroNumero(cpuBruta.clockMaxMHz),
      temperaturaC: primeiroNumero(sensores.temperaturaCpuC, cpuBruta.temperaturaC,
        metricas.temperaturaCpuC),
      throttling: booleano(sensores.throttlingCpu ?? cpuBruta.throttling
        ?? metricas.throttlingCpu),
      usoPct: primeiroNumero(metricas.cpuPct, cpuBruta.usoPct),
    },
    gpus: gpus.map((g) => ({
      nome: primeiroTexto(g.nome, g.modelo),
      fabricante: primeiroTexto(g.fabricante),
      vramGB: primeiroNumero(g.vramGB),
      driver: primeiroTexto(g.driver, g.versaoDriver),
      dataDriver: primeiroTexto(g.dataDriver),
      temperaturaC: primeiroNumero(g.temperaturaC,
        gpus.length === 1 ? sensores.temperaturaGpuC : null),
      throttling: booleano(g.throttling),
      usoPct: primeiroNumero(g.usoPct, gpus.length === 1 ? metricas.gpuPct : null),
      estado: primeiroTexto(g.estado),
      codigoErro: primeiroNumero(g.codigoErro),
      bruto: g,
    })),
    memoria: {
      totalGB, usadaGB, livreGB, usoPct,
      slots: primeiroNumero(memBruta.slots),
      modulos: lista(memBruta.modulos),
    },
    discos: discos.map((x, i) => {
      const smart = objeto(x.smart);
      return {
        nome: primeiroTexto(x.nome, x.modelo) || `Disco ${i + 1}`,
        fabricante: primeiroTexto(x.fabricante),
        modelo: primeiroTexto(x.modelo),
        tipo: primeiroTexto(x.tipo),
        barramento: primeiroTexto(x.barramento),
        tamanhoGB: primeiroNumero(x.tamanhoGB, x.capacidadeGB),
        saude: primeiroTexto(x.saude, smart.saude),
        statusOperacional: primeiroTexto(x.statusOperacional, x.estado),
        temperaturaC: primeiroNumero(x.temperaturaC, smart.temperaturaC),
        setoresRealocados: primeiroNumero(x.setoresRealocados, smart.setoresRealocados,
          smart.realocados),
        setoresPendentes: primeiroNumero(x.setoresPendentes, smart.setoresPendentes,
          smart.pendentes),
        setoresIncorrigiveis: primeiroNumero(x.setoresIncorrigiveis,
          smart.setoresIncorrigiveis),
        vidaUtilRestantePct: primeiroNumero(x.vidaUtilRestantePct,
          smart.vidaUtilRestantePct, x.vidaRestantePct),
        desgastePct: primeiroNumero(x.desgastePct, smart.desgastePct, x.desgaste),
        errosLeitura: primeiroNumero(x.errosLeitura, smart.errosLeitura),
        horasLigado: primeiroNumero(x.horasLigado, smart.horasLigado),
        bruto: x,
      };
    }),
    unidades: unidades.map((u) => {
      const totalBytes = numero(u.totalBytes);
      const livreBytes = numero(u.livreBytes);
      const total = primeiroNumero(u.totalGB);
      const livre = primeiroNumero(u.livreGB);
      let livrePct = null;
      if (totalBytes > 0 && livreBytes !== null) livrePct = 100 * livreBytes / totalBytes;
      else if (total > 0 && livre !== null) livrePct = 100 * livre / total;
      else livrePct = primeiroNumero(u.livrePct, u.percentualLivre);
      return {
        letra: primeiroTexto(u.letra, u.nome, u.pontoMontagem) || 'unidade',
        rotulo: primeiroTexto(u.rotulo),
        totalGB: total !== null ? total
          : (totalBytes !== null ? totalBytes / 1073741824 : null),
        livreGB: livre !== null ? livre
          : (livreBytes !== null ? livreBytes / 1073741824 : null),
        livrePct,
        sistema: booleano(u.sistema) === true
          || /^c:?$/i.test(primeiroTexto(u.letra) || ''),
      };
    }),
    rede: adaptadores.map((r) => ({
      nome: primeiroTexto(r.nome, r.descricao) || 'adaptador de rede',
      descricao: primeiroTexto(r.descricao),
      estado: primeiroTexto(r.estado, r.status),
      conectado: booleano(r.conectado)
        ?? (/conectado|connected|up|ativo/i.test(r.estado || '') ? true
          : /desconectado|disconnected|down|inativo/i.test(r.estado || '') ? false : null),
      velocidadeLink: primeiroTexto(r.velocidadeLink),
      ip: primeiroTexto(r.ip, r.enderecoIp, lista(r.ips).length ? null : r.ipv4),
      gatewayInformado: temCampo(r, 'gateway', 'gatewayPadrao'),
      gateway: primeiroTexto(r.gateway, r.gatewayPadrao),
      dnsInformado: temCampo(r, 'dns', 'servidoresDns'),
      dns: Array.isArray(r.dns) ? r.dns.map(texto).filter(Boolean)
        : Array.isArray(r.servidoresDns) ? r.servidoresDns.map(texto).filter(Boolean)
          : texto(r.dns) ? [texto(r.dns)] : [],
      driver: primeiroTexto(r.driver, r.versaoDriver),
      dataDriver: primeiroTexto(r.dataDriver),
      codigoErro: primeiroNumero(r.codigoErro),
      bruto: r,
    })),
    bateria: bateriaBruta ? {
      nome: primeiroTexto(bateriaBruta.nome) || 'Bateria',
      cargaPct: primeiroNumero(bateriaBruta.cargaPct),
      estado: primeiroTexto(bateriaBruta.estado),
      capacidadeAtualMWh: primeiroNumero(bateriaBruta.capacidadeAtualMWh,
        bateriaBruta.capacidadePlenaMWh, bateriaBruta.capacidadeAtual),
      capacidadeProjetoMWh: primeiroNumero(bateriaBruta.capacidadeProjetoMWh,
        bateriaBruta.capacidadeOriginalMWh, bateriaBruta.capacidadeProjeto),
      saudePct: primeiroNumero(bateriaBruta.saudePct, bateriaBruta.desgasteSaudePct),
      ciclos: primeiroNumero(bateriaBruta.ciclos),
      minutosRestantes: primeiroNumero(bateriaBruta.minutosRestantes),
    } : null,
    processos: processosBrutos.map((p) => ({
      nome: primeiroTexto(p.nome, p.processo) || 'processo',
      instancias: primeiroNumero(p.instancias),
      memoriaMB: primeiroNumero(p.memoriaMB, p.memoria),
      cpuPct: primeiroNumero(p.cpuPct, p.usoCpuPct),
      cpuSegundos: primeiroNumero(p.cpuSegundos),
    })),
    drivers: drivers.map((d) => ({
      nome: primeiroTexto(d.nome, d.dispositivo, d.descricao) || 'driver',
      versao: primeiroTexto(d.versao, d.driver),
      data: primeiroTexto(d.data, d.dataDriver),
      codigoErro: primeiroNumero(d.codigoErro, d.erro),
      estado: primeiroTexto(d.estado),
    })),
    dispositivosProblema: dispositivosProblema.map((x) => ({
      nome: primeiroTexto(x.nome, x.dispositivo) || 'dispositivo',
      codigoErro: primeiroNumero(x.codigoErro, x.erro),
    })),
    sensoresLista: lista(c.sensores).map((s) => ({
      nome: primeiroTexto(s.nome) || 'sensor',
      tipo: primeiroTexto(s.tipo),
      temperaturaC: primeiroNumero(s.temperaturaC, s.valorC),
      throttling: booleano(s.throttling),
    })),
    problemasExistentes: lista(c.problemas).concat(lista(c.problemasExistentes)),
  };
}

/* ================= regras de diagnóstico ================= */

function diagnosticar(coleta, opcoes = {}) {
  const agora = dataValida(opcoes.agora) || new Date();
  const d = normalizarColeta(coleta);
  const achados = []; // { diagnostico, grupo }
  const add = (grupo, nome, componente, gravidade, evidencias, causaProvavel,
    recomendacao, confianca) => {
    achados.push({
      grupo,
      diagnostico: {
        nome, componente, gravidade,
        evidencias: evidencias.filter(Boolean),
        causaProvavel, recomendacao, confianca,
      },
    });
  };
  const avaliadas = new Set();
  const semDados = new Set();
  const marca = (area, temDado) => (temDado ? avaliadas : semDados).add(area);

  /* ---- temperaturas e throttling ---- */
  const tempCpu = d.cpu.temperaturaC;
  marca('temperatura do processador', tempCpu !== null);
  if (tempCpu !== null && tempCpu >= 80) {
    const gravidade = tempCpu >= 95 ? 'critico' : tempCpu >= 90 ? 'alto' : 'medio';
    add('termico-cpu', 'Temperatura do processador alta', 'Processador', gravidade,
      [`Temperatura lida: ${formatarNumero(tempCpu, 1)} °C.`,
        d.cpu.nome ? `Processador: ${d.cpu.nome}.` : null,
        d.cpu.usoPct !== null ? `Uso do processador na leitura: ${formatarNumero(d.cpu.usoPct)}%.` : null],
      'Refrigeração insuficiente: poeira nas ventoinhas/dissipador, pasta térmica ressecada, gabinete mal ventilado ou carga pesada prolongada.',
      'Confira poeira e ventoinhas, troque a pasta térmica se ela for antiga e garanta entrada/saída de ar livre no gabinete. Se continuar acima de 90 °C em uso leve, procure assistência antes de usar pesado.',
      'alta');
  }
  marca('throttling do processador', d.cpu.throttling !== null);
  if (d.cpu.throttling === true) {
    add('termico-cpu', 'Processador reduzindo a velocidade para se proteger (throttling)',
      'Processador', tempCpu !== null && tempCpu >= 90 ? 'alto' : 'medio',
      ['A coleta declara throttling ativo no processador.',
        tempCpu !== null ? `Temperatura lida: ${formatarNumero(tempCpu, 1)} °C.` : null],
      'O processador atingiu limite de temperatura ou de energia e cortou o clock para não danificar — desempenho cai justamente sob carga.',
      'Trate a causa térmica (limpeza, pasta térmica, ventilação) e confira o plano de energia. Depois, repita a carga e veja se o throttling some.',
      'alta');
  }
  d.gpus.forEach((g, i) => {
    const rotulo = g.nome || `Placa de vídeo ${i + 1}`;
    if (g.temperaturaC !== null && g.temperaturaC >= 83) {
      const gravidade = g.temperaturaC >= 95 ? 'critico'
        : g.temperaturaC >= 90 ? 'alto' : 'medio';
      add(`termico-gpu-${i}`, 'Temperatura da placa de vídeo alta', rotulo, gravidade,
        [`Temperatura lida: ${formatarNumero(g.temperaturaC, 1)} °C.`,
          g.usoPct !== null ? `Uso da placa na leitura: ${formatarNumero(g.usoPct)}%.` : null],
        'Refrigeração da placa insuficiente: poeira, ventoinha parada/fraca, pasta térmica antiga ou gabinete quente.',
        'Limpe a placa e o gabinete, confira se as ventoinhas giram sob carga e melhore o fluxo de ar. Acima de 95 °C, evite jogo/carga pesada até resolver.',
        'alta');
    }
    if (g.throttling === true) {
      add(`termico-gpu-${i}`, 'Placa de vídeo reduzindo a velocidade para se proteger (throttling)',
        rotulo, 'medio',
        ['A coleta declara throttling ativo na placa de vídeo.',
          g.temperaturaC !== null
            ? `Temperatura lida: ${formatarNumero(g.temperaturaC, 1)} °C.` : null],
        'Limite de temperatura ou de energia da placa atingido sob carga.',
        'Melhore a refrigeração da placa/gabinete e confira a fonte de alimentação; repita a carga para confirmar.',
        'alta');
    }
  });
  marca('temperatura da placa de vídeo',
    d.gpus.some((g) => g.temperaturaC !== null));
  d.sensoresLista.forEach((s) => {
    if (s.temperaturaC === null || s.temperaturaC < 85) return;
    if (/cpu|processador/i.test(`${s.tipo} ${s.nome}`) && tempCpu !== null) return;
    if (/gpu|video|vídeo/i.test(`${s.tipo} ${s.nome}`)
      && d.gpus.some((g) => g.temperaturaC !== null)) return;
    add(`termico-sensor-${semAcento(s.nome)}`, `Temperatura alta no sensor ${s.nome}`,
      s.nome, s.temperaturaC >= 95 ? 'alto' : 'medio',
      [`Temperatura lida: ${formatarNumero(s.temperaturaC, 1)} °C.`],
      'Componente trabalhando quente demais para o conforto, provavelmente por refrigeração insuficiente.',
      'Confira poeira, ventoinhas e ventilação do gabinete; acompanhe se a temperatura cai.',
      'media');
  });

  /* ---- discos: SMART/desgaste e espaço ---- */
  marca('discos (saúde/SMART)', d.discos.length > 0);
  d.discos.forEach((x, i) => {
    const grupo = `disco-${i}`;
    const rotulo = x.nome;
    const ehSsd = /ssd|nvme/i.test(`${x.tipo} ${x.barramento} ${x.nome}`);
    if (x.saude && !/healthy|saudavel|saudável|ok/i.test(x.saude)
      && !/unknown|desconhec/i.test(x.saude)) {
      add(grupo, 'Disco com saúde comprometida', rotulo, 'critico',
        [`O disco reporta saúde “${x.saude}”.`,
          x.tipo ? `Tipo: ${x.tipo}${x.barramento ? ` (${x.barramento})` : ''}.` : null],
        'O próprio firmware do disco sinaliza degradação — pode ser desgaste avançado ou falha a caminho.',
        'Faça backup dos arquivos importantes agora e planeje a troca do disco. Não confie dados únicos nele.',
        'alta');
    }
    if (x.statusOperacional && !/ok|online/i.test(x.statusOperacional)) {
      add(grupo, 'Disco em estado operacional anormal', rotulo, 'medio',
        [`Estado reportado: “${x.statusOperacional}”.`],
        'O Windows não considera o disco totalmente normal: conexão instável, disco degradando ou prestes a sair do ar.',
        'Confira cabos/conexão, faça backup e acompanhe; se repetir, avalie a troca.',
        'media');
    }
    const realocados = x.setoresRealocados;
    if (realocados !== null && realocados > 0) {
      add(grupo, 'Setores realocados no disco (SMART)', rotulo,
        realocados >= 100 ? 'critico' : realocados >= 10 ? 'alto' : 'medio',
        [`Setores realocados: ${formatarNumero(realocados)}.`,
          x.setoresPendentes > 0
            ? `Setores pendentes também presentes: ${formatarNumero(x.setoresPendentes)}.` : null],
        'Áreas defeituosas da mídia foram substituídas por reservas. Em disco mecânico isso costuma avançar; indica superfície degradando.',
        'Backup imediato do que importa e planeje a troca. Acompanhe o número: se crescer entre coletas, a troca é urgente.',
        'alta');
    }
    const pendentes = x.setoresPendentes;
    if (pendentes !== null && pendentes > 0) {
      add(grupo, 'Setores pendentes no disco (SMART)', rotulo,
        pendentes >= 10 ? 'critico' : 'alto',
        [`Setores pendentes (instáveis): ${formatarNumero(pendentes)}.`],
        'Há setores que o disco não conseguiu ler e aguarda remapear — leitura pode travar ou falhar nesses pontos.',
        'Faça backup agora, evite gravar dados importantes nesse disco e planeje a troca.',
        'alta');
    }
    if (x.setoresIncorrigiveis !== null && x.setoresIncorrigiveis > 0) {
      add(grupo, 'Setores incorrigíveis no disco (SMART)', rotulo, 'alto',
        [`Setores incorrigíveis: ${formatarNumero(x.setoresIncorrigiveis)}.`],
        'Erros de leitura que a correção interna do disco não conseguiu recuperar — dado naquela área pode estar perdido.',
        'Backup do que ainda lê e troca do disco planejada.',
        'alta');
    }
    const vidaRestante = x.vidaUtilRestantePct !== null ? x.vidaUtilRestantePct
      : (x.desgastePct !== null ? 100 - x.desgastePct : null);
    if (vidaRestante !== null && vidaRestante <= 40) {
      const gravidade = vidaRestante <= 10 ? 'critico'
        : vidaRestante <= 20 ? 'alto' : 'medio';
      add(grupo, ehSsd ? 'SSD com vida útil baixa (desgaste)' : 'Disco com vida útil baixa',
        rotulo, gravidade,
        [`Vida útil restante estimada: ${formatarNumero(vidaRestante)}%.`,
          x.desgastePct !== null ? `Desgaste reportado: ${formatarNumero(x.desgastePct)}%.` : null,
          x.horasLigado !== null ? `Horas ligado: ${formatarNumero(x.horasLigado)} h.` : null],
        'As células de memória do SSD já consumiram a maior parte dos ciclos de escrita previstos pelo fabricante.',
        vidaRestante <= 20
          ? 'Backup agora e troque o SSD em breve: perto do fim da vida útil a falha pode ser repentina.'
          : 'Mantenha backup em dia e planeje a troca nos próximos meses, acompanhando o desgaste.',
        'alta');
    }
    if (x.temperaturaC !== null && x.temperaturaC >= 60) {
      add(grupo, 'Disco trabalhando quente', rotulo,
        x.temperaturaC >= 70 ? 'alto' : 'medio',
        [`Temperatura do disco: ${formatarNumero(x.temperaturaC, 1)} °C.`],
        'Calor acumulado no gabinete ou disco sem dissipador/ventilação — acelera o desgaste, principalmente em SSD NVMe.',
        'Melhore o fluxo de ar sobre o disco; em NVMe, um dissipador simples ajuda bastante.',
        'alta');
    }
  });

  marca('espaço em disco', d.unidades.some((u) => u.livrePct !== null));
  d.unidades.forEach((u) => {
    if (u.livrePct === null) return;
    const livre = u.livrePct;
    let gravidade = null;
    if (livre < 5) gravidade = 'critico';
    else if (livre < 10) gravidade = 'alto';
    else if (livre < 15) gravidade = 'medio';
    else if (livre < 20 && u.sistema) gravidade = 'baixo';
    if (!gravidade) return;
    add(`espaco-${semAcento(u.letra)}`,
      gravidade === 'critico' ? `Unidade ${u.letra} quase cheia`
        : `Unidade ${u.letra} com pouco espaço livre`,
      `Unidade ${u.letra}`, gravidade,
      [`Espaço livre: ${formatarNumero(livre, 1)}%`
        + (u.livreGB !== null && u.totalGB !== null
          ? ` (${formatarNumero(u.livreGB, 1)} GB de ${formatarNumero(u.totalGB, 1)} GB).`
          : '.')],
      'Disco cheio deixa o Windows lento, trava atualizações e pode impedir programas de abrir ou salvar.',
      'Libere espaço: esvazie a Lixeira, apague arquivos grandes que não usa, desinstale programas esquecidos e mova mídia para outro disco.',
      'alta');
  });

  /* ---- memória ---- */
  const mem = d.memoria;
  marca('memória RAM', mem.totalGB !== null || mem.usoPct !== null);
  if (mem.totalGB !== null && mem.totalGB < 16) {
    const gravidade = mem.totalGB < 4 ? 'alto' : mem.totalGB < 8 ? 'medio' : 'baixo';
    add('memoria', 'Quantidade de memória RAM baixa para o uso atual', 'Memória RAM',
      gravidade,
      [`RAM instalada: ${formatarNumero(mem.totalGB, 1)} GB.`,
        mem.modulos.length ? `Pentes instalados: ${mem.modulos.length}.` : null],
      'Pouca RAM faz o Windows usar o disco como apoio (paginação) ao abrir vários programas e abas, e tudo fica lento.',
      mem.slots && mem.modulos.length && mem.modulos.length < mem.slots
        ? 'Há slot livre: um pente compatível da mesma velocidade é o caminho mais barato para chegar a 16 GB.'
        : 'Considere ampliar para 16 GB trocando/adicionando pentes compatíveis com a placa-mãe.',
      'media');
  }
  if (mem.usoPct !== null && mem.usoPct >= 85) {
    const gravidade = mem.usoPct >= 95 ? 'alto' : mem.usoPct >= 90 ? 'medio' : 'baixo';
    add('memoria', 'Memória RAM quase toda ocupada', 'Memória RAM', gravidade,
      [`Uso de RAM na coleta: ${formatarNumero(mem.usoPct, 1)}%`
        + (mem.usadaGB !== null && mem.totalGB !== null
          ? ` (${formatarNumero(mem.usadaGB, 1)} GB de ${formatarNumero(mem.totalGB, 1)} GB).`
          : '.')],
      'Programas abertos consumindo quase toda a RAM; o excedente vai para o disco e o PC perde fôlego. É uma foto do momento — pode ser pico passageiro.',
      'Feche o que não está usando e veja qual processo mais consome. Se repetir em uso normal, ampliar a RAM resolve.',
      'media');
  }

  /* ---- drivers e dispositivos ---- */
  marca('drivers/dispositivos', d.drivers.length > 0
    || d.dispositivosProblema.length > 0 || d.gpus.length > 0 || d.rede.length > 0);
  d.dispositivosProblema.forEach((x) => {
    if (x.codigoErro === 0) return;
    add(`dispositivo-${semAcento(x.nome)}`, 'Dispositivo com erro no Windows', x.nome,
      x.codigoErro !== null ? 'alto' : 'medio',
      [x.codigoErro !== null
        ? `Código de erro do Gerenciador de Dispositivos: ${formatarNumero(x.codigoErro)}.`
        : 'O Windows marca o dispositivo com problema.'],
      'Geralmente driver faltando, incompatível ou dispositivo com defeito.',
      'Abra o Gerenciador de Dispositivos, ache o item com triângulo amarelo e atualize/reinstale o driver pelo fabricante.',
      'alta');
  });
  const driverAntigo = (nome, componente, data, versao, limiteAnos, grupo) => {
    const dias = idadeDias(data, agora);
    if (dias === null) return;
    const anos = dias / 365;
    if (anos < limiteAnos) return;
    add(grupo, nome, componente, anos >= limiteAnos + 2 ? 'medio' : 'baixo',
      [`Driver de ${dataBr(data)} (${formatarNumero(anos, 1)} anos)`
        + (versao ? `, versão ${versao}.` : '.')],
      'Driver muito antigo pode causar travamento, incompatibilidade com o Windows atual e perda de correções de segurança/desempenho.',
      'Atualize pelo site do fabricante do componente ou pelo Windows Update (atualizações opcionais).',
      'media');
  };
  d.gpus.forEach((g, i) => {
    driverAntigo('Driver de vídeo antigo', g.nome || `Placa de vídeo ${i + 1}`,
      g.dataDriver, g.driver, 2, `driver-gpu-${i}`);
    if (g.codigoErro !== null && g.codigoErro !== 0) {
      add(`driver-gpu-${i}`, 'Placa de vídeo com erro no Windows',
        g.nome || `Placa de vídeo ${i + 1}`, 'alto',
        [`Código de erro: ${formatarNumero(g.codigoErro)}.`],
        'Driver de vídeo com defeito ou placa não inicializando direito.',
        'Reinstale o driver de vídeo do fabricante (instalação limpa) e confira encaixe/energia da placa.',
        'alta');
    }
  });
  d.rede.forEach((r, i) => {
    driverAntigo('Driver de rede antigo', r.nome, r.dataDriver, r.driver, 5,
      `driver-rede-${i}`);
    if (r.codigoErro !== null && r.codigoErro !== 0) {
      add(`driver-rede-${i}`, 'Adaptador de rede com erro no Windows', r.nome, 'alto',
        [`Código de erro: ${formatarNumero(r.codigoErro)}.`],
        'Driver de rede com defeito ou adaptador não inicializando.',
        'Atualize/reinstale o driver do adaptador pelo fabricante da placa-mãe/adaptador.',
        'alta');
    }
  });
  d.drivers.forEach((drv) => {
    if (drv.codigoErro !== null && drv.codigoErro !== 0) {
      add(`driver-${semAcento(drv.nome)}`, 'Driver/dispositivo com erro', drv.nome,
        'alto',
        [`Código de erro: ${formatarNumero(drv.codigoErro)}.`,
          drv.versao ? `Versão do driver: ${drv.versao}.` : null],
        'Driver faltando, incompatível ou dispositivo com defeito.',
        'Atualize/reinstale esse driver pelo fabricante do dispositivo.',
        'alta');
    } else {
      driverAntigo('Driver antigo', drv.nome, drv.data, drv.versao, 3,
        `driver-${semAcento(drv.nome)}`);
    }
  });

  /* ---- segurança: Defender e firewall ---- */
  const def = d.windows.defender;
  marca('antivírus (Defender)', def !== null
    && (def.ativo !== null || def.tempoReal !== null));
  if (def && !def.passivo && (def.ativo === false || def.tempoReal === false)) {
    add('defender', 'Proteção do Windows Defender desligada', 'Segurança do Windows',
      'critico',
      [def.ativo === false ? 'Antivírus do Defender consta desligado.' : null,
        def.tempoReal === false ? 'Proteção em tempo real consta desligada.' : null],
      'Sem a proteção em tempo real, vírus e arquivos maliciosos entram sem ninguém barrar (se não houver outro antivírus ativo).',
      'Reative em Configurações → Privacidade e segurança → Segurança do Windows → Proteção contra vírus e ameaças. Se usa outro antivírus, confirme que ele está ativo.',
      'alta');
  }
  if (def && !def.passivo && def.assinaturas) {
    const dias = idadeDias(def.assinaturas, agora);
    if (dias !== null && dias > 7) {
      add('defender-assinaturas', 'Assinaturas do antivírus desatualizadas',
        'Segurança do Windows', dias > 30 ? 'alto' : 'medio',
        [`Última atualização das definições: ${dataBr(def.assinaturas)} (${dias} dias).`],
        'Antivírus com definições velhas não reconhece ameaças novas.',
        'Abra Segurança do Windows e verifique atualizações de proteção; confira também o Windows Update.',
        'alta');
    }
  }
  const fw = d.windows.firewall;
  marca('firewall', fw !== null
    && (fw.ativo !== null || fw.dominio !== null || fw.privado !== null
      || fw.publico !== null));
  if (fw) {
    const perfis = [['domínio', fw.dominio], ['privado', fw.privado],
      ['público', fw.publico]].filter(([, v]) => v !== null);
    const desligados = perfis.filter(([, v]) => v === false).map(([n]) => n);
    if (fw.ativo === false || (perfis.length && desligados.length === perfis.length)) {
      add('firewall', 'Firewall do Windows desligado', 'Segurança do Windows', 'alto',
        [fw.ativo === false ? 'Firewall consta desligado.' : null,
          desligados.length ? `Perfis desligados: ${desligados.join(', ')}.` : null],
        'Sem firewall, serviços e portas do PC ficam expostos à rede local e, dependendo do roteador, à internet.',
        'Reative em Configurações → Privacidade e segurança → Segurança do Windows → Firewall e proteção de rede.',
        'alta');
    } else if (desligados.length) {
      add('firewall', 'Firewall desligado em parte dos perfis de rede',
        'Segurança do Windows', 'medio',
        [`Perfis desligados: ${desligados.join(', ')}.`],
        'Na rede desse perfil o PC fica sem a barreira do firewall.',
        'Reative o firewall para todos os perfis, salvo necessidade consciente e temporária.',
        'alta');
    }
  }

  /* ---- atualizações do Windows ---- */
  const upd = d.windows.ultimaAtualizacao;
  marca('atualizações do Windows', !!(upd && upd.data)
    || d.windows.atualizacoesPendentes !== null);
  if (upd && upd.data) {
    const dias = idadeDias(upd.data, agora);
    if (dias !== null && dias > 35) {
      add('atualizacoes', 'Windows há muito tempo sem atualização', 'Windows Update',
        dias > 90 ? 'alto' : dias > 60 ? 'medio' : 'baixo',
        [`Última atualização instalada: ${upd.codigo ? `${upd.codigo} em ` : ''}${dataBr(upd.data)} (${dias} dias).`],
        'Atualizações mensais trazem correções de segurança; muito tempo sem instalar deixa falhas conhecidas abertas — ou o Windows Update está travado/pausado.',
        'Abra Configurações → Windows Update e clique em “Verificar se há atualizações”. Se der erro repetido, anote o código.',
        'alta');
    }
  }
  if (d.windows.atualizacoesPendentes !== null
    && d.windows.atualizacoesPendentes > 0) {
    add('atualizacoes', 'Atualizações do Windows pendentes', 'Windows Update',
      d.windows.atualizacoesPendentes >= 5 ? 'medio' : 'baixo',
      [`Atualizações aguardando instalação: ${formatarNumero(d.windows.atualizacoesPendentes)}.`],
      'Correções já baixadas/disponíveis ainda não aplicadas.',
      'Instale pelo Windows Update num momento em que possa reiniciar.',
      'alta');
  }
  if (d.windows.reinicioPendente === true) {
    add('atualizacoes', 'Reinício pendente para concluir atualização', 'Windows Update',
      'baixo',
      ['A coleta declara reinício pendente.'],
      'Atualização ou driver só termina de instalar após reiniciar; adiar demais acumula pendência.',
      'Salve o trabalho e reinicie o computador.',
      'alta');
  }

  /* ---- eventos críticos e tela azul ---- */
  const telas = d.windows.telasAzuis;
  const eventos = d.windows.eventosCriticos;
  marca('eventos críticos/tela azul', telas !== null || eventos !== null);
  if (telas !== null && telas > 0) {
    add('eventos', telas >= 2 ? 'Telas azuis recorrentes' : 'Tela azul registrada',
      'Windows', telas >= 5 ? 'critico' : telas >= 2 ? 'alto' : 'medio',
      [`Telas azuis registradas: ${formatarNumero(telas)}.`,
        d.windows.ultimoErroTelaAzul
          ? `Último código de parada: ${d.windows.ultimoErroTelaAzul}.` : null],
      'Causas comuns: driver com defeito (vídeo/rede), memória instável, disco degradando ou superaquecimento.',
      'Anote o código de parada, atualize drivers principais, teste a memória (Diagnóstico de Memória do Windows) e confira temperatura e saúde do disco neste relatório.',
      'alta');
  }
  if (eventos !== null && eventos > 0) {
    add('eventos', 'Eventos críticos no registro do Windows', 'Windows',
      eventos >= 10 ? 'alto' : eventos >= 3 ? 'medio' : 'baixo',
      [`Eventos críticos registrados: ${formatarNumero(eventos)}.`],
      'Desligamentos inesperados, falhas de serviço/driver ou travamentos registrados pelo sistema.',
      'Veja o Visualizador de Eventos (registros do Sistema) nos horários dos eventos para achar a origem; se coincidir com tela azul, trate aquela causa primeiro.',
      'media');
  }

  /* ---- rede: gateway/DNS (só adaptador conectado e campo informado) ---- */
  marca('rede (gateway/DNS)', d.rede.some((r) => r.conectado === true
    && (r.gatewayInformado || r.dnsInformado)));
  d.rede.forEach((r, i) => {
    if (r.conectado !== true) return; // desconectado não é defeito
    const grupo = `rede-${i}`;
    if (r.ip && /^169\.254\./.test(r.ip)) {
      add(grupo, 'Adaptador de rede sem endereço válido (APIPA)', r.nome, 'alto',
        [`Endereço IP atual: ${r.ip} (faixa automática de emergência).`],
        'O PC não recebeu endereço do roteador (DHCP) e inventou um endereço local — sem acesso normal à rede/internet.',
        'Confira cabo/Wi-Fi e o roteador, reinicie o adaptador e rode a solução de problemas de rede do Windows.',
        'alta');
      return;
    }
    if (r.gatewayInformado && !r.gateway && r.ip) {
      add(grupo, 'Rede conectada sem gateway padrão', r.nome, 'alto',
        [`IP do adaptador: ${r.ip}.`, 'Gateway padrão: nenhum informado na coleta.'],
        'Sem gateway, o PC fala só com a rede local e não sai para a internet — configuração incompleta ou DHCP falhando.',
        'Reconecte a rede para renovar o DHCP; se o IP for manual, preencha o gateway (geralmente o endereço do roteador).',
        'alta');
    }
    if (r.dnsInformado && r.dns.length === 0 && r.ip) {
      add(grupo, 'Rede conectada sem servidor DNS', r.nome, 'medio',
        [`IP do adaptador: ${r.ip}.`, 'Servidores DNS: nenhum informado na coleta.'],
        'Sem DNS, nomes de sites não viram endereço: a internet parece “caída” mesmo com conexão.',
        'Deixe o DNS automático (DHCP) ou configure um DNS conhecido nas propriedades do adaptador.',
        'alta');
    }
  });

  /* ---- bateria ---- */
  const bat = d.bateria;
  marca('bateria', bat !== null && (bat.saudePct !== null
    || (bat.capacidadeAtualMWh !== null && bat.capacidadeProjetoMWh > 0)));
  if (bat) {
    let saude = bat.saudePct;
    if (saude === null && bat.capacidadeAtualMWh !== null
      && bat.capacidadeProjetoMWh > 0) {
      saude = 100 * bat.capacidadeAtualMWh / bat.capacidadeProjetoMWh;
    }
    if (saude !== null && saude < 80) {
      add('bateria', 'Bateria desgastada', bat.nome,
        saude < 50 ? 'alto' : saude < 70 ? 'medio' : 'baixo',
        [`Capacidade atual: ${formatarNumero(saude, 1)}% da capacidade de projeto`
          + (bat.capacidadeAtualMWh !== null && bat.capacidadeProjetoMWh !== null
            ? ` (${formatarNumero(bat.capacidadeAtualMWh)} mWh de ${formatarNumero(bat.capacidadeProjetoMWh)} mWh).`
            : '.'),
          bat.ciclos !== null ? `Ciclos de carga: ${formatarNumero(bat.ciclos)}.` : null],
        'Desgaste natural das células com ciclos e idade: a bateria guarda cada vez menos carga.',
        saude < 50
          ? 'Planeje a troca da bateria e mantenha o carregador por perto; abaixo de 50% o tempo fora da tomada cai muito.'
          : 'Acompanhe a autonomia; quando ela atrapalhar o uso, a troca da bateria resolve.',
        'alta');
    }
    if (bat.cargaPct !== null && bat.cargaPct <= 20
      && !/carregando|charging/i.test(bat.estado || '')) {
      add('bateria-carga', 'Bateria com carga baixa', bat.nome, 'informativo',
        [`Carga atual: ${formatarNumero(bat.cargaPct)}%${bat.estado ? ` (${bat.estado})` : ''}.`],
        'Carga baixa no momento da coleta, sem sinal de carregamento.',
        'Conecte o carregador para não desligar no meio do uso.',
        'alta');
    }
  }

  /* ---- processo pesado (só com uso atual; CPU acumulada não prova) ---- */
  marca('processos', d.processos.some((p) => p.cpuPct !== null
    || p.memoriaMB !== null));
  const pesados = d.processos
    .map((p) => {
      const memPct = (p.memoriaMB !== null && mem.totalGB > 0)
        ? 100 * p.memoriaMB / (mem.totalGB * 1024) : null;
      return { ...p, memPct };
    })
    .filter((p) => (p.cpuPct !== null && p.cpuPct >= 30)
      || (p.memPct !== null && p.memPct >= 35))
    .sort((a, b) => Math.max(b.cpuPct || 0, b.memPct || 0)
      - Math.max(a.cpuPct || 0, a.memPct || 0))
    .slice(0, 3);
  pesados.forEach((p) => {
    const maior = Math.max(p.cpuPct || 0, p.memPct || 0);
    add(`processo-${semAcento(p.nome)}`, 'Processo consumindo muito recurso agora',
      p.nome, maior >= 80 ? 'alto' : maior >= 50 ? 'medio' : 'baixo',
      [p.cpuPct !== null ? `Uso de processador: ${formatarNumero(p.cpuPct, 1)}%.` : null,
        p.memoriaMB !== null
          ? `Memória: ${formatarNumero(p.memoriaMB)} MB`
            + (p.memPct !== null ? ` (${formatarNumero(p.memPct, 1)}% da RAM)` : '')
            + (p.instancias ? ` em ${formatarNumero(p.instancias)} instância(s).` : '.')
          : null],
      'É uma foto do momento: pode ser trabalho legítimo (jogo, render, atualização) ou programa travado/vazando memória.',
      'Se você não está usando esse programa, feche-o e veja se o PC alivia. Se repetir sem motivo, atualize ou reinstale o programa.',
      'media');
  });

  /* ---- problemas já existentes (outra análise): normaliza sem duplicar ---- */
  const mapaGravidade = {
    critico: 'critico', 'crítico': 'critico', alto: 'alto', atencao: 'medio',
    'atenção': 'medio', medio: 'medio', 'médio': 'medio', baixo: 'baixo',
    info: 'informativo', informativo: 'informativo',
  };
  const jaTem = (nome, componente) => achados.some((a) => {
    const n1 = semAcento(a.diagnostico.nome);
    const n2 = semAcento(nome);
    return n1 === n2
      || (semAcento(a.diagnostico.componente) === semAcento(componente)
        && n1.split(' ').filter((w) => w.length > 4)
          .some((w) => n2.includes(w)));
  });
  d.problemasExistentes.forEach((p) => {
    const nome = primeiroTexto(p.nome, p.titulo, p.problema);
    if (!nome) return;
    const componente = primeiroTexto(p.componente) || 'Computador';
    if (jaTem(nome, componente)) return; // mesmo fato já diagnosticado aqui
    const gravidade = mapaGravidade[semAcento(p.gravidade)] || 'baixo';
    const evidencias = Array.isArray(p.evidencias)
      ? p.evidencias.map(texto).filter(Boolean)
      : [primeiroTexto(p.explicacao, p.evidencia, p.detalhe)].filter(Boolean);
    add(`existente-${semAcento(nome)}`, nome, componente, gravidade,
      evidencias.length ? evidencias : ['Problema apontado por análise anterior.'],
      primeiroTexto(p.causaProvavel, p.causa)
        || 'Causa não detalhada na análise anterior.',
      primeiroTexto(p.recomendacao, p.sugestao)
        || 'Revise esse item e acompanhe se persiste na próxima coleta.',
      ['baixa', 'media', 'alta'].includes(semAcento(p.confianca))
        ? semAcento(p.confianca) : 'media');
  });

  /* ---- ordena, deduplica idênticos e calcula a nota ---- */
  const vistos = new Set();
  const unicos = achados.filter((a) => {
    const chave = `${semAcento(a.diagnostico.nome)}|${semAcento(a.diagnostico.componente)}`;
    if (vistos.has(chave)) return false;
    vistos.add(chave);
    return true;
  }).sort((a, b) => ORDEM_GRAVIDADE[a.diagnostico.gravidade]
    - ORDEM_GRAVIDADE[b.diagnostico.gravidade]
    || a.diagnostico.nome.localeCompare(b.diagnostico.nome, 'pt-BR'));

  const { nota, penalidades } = notaComPenalidades(unicos);
  const diagnosticos = unicos.map((a) => a.diagnostico);
  const contagem = {};
  GRAVIDADES.forEach((g) => {
    contagem[g] = diagnosticos.filter((x) => x.gravidade === g).length;
  });
  const areasAvaliadas = [...avaliadas];
  const areasSemDados = [...semDados].filter((a) => !avaliadas.has(a));
  const suficiente = areasAvaliadas.length >= 3;

  return {
    diagnosticos,
    notaSaude: nota,
    penalidades,
    contagemPorGravidade: contagem,
    cobertura: { areasAvaliadas, areasSemDados, dadosSuficientes: suficiente },
    resumo: montarResumo(nota, diagnosticos, suficiente, areasSemDados),
    geradoEm: agora.toISOString(),
    coleta: d, // normalizada, para os relatórios reaproveitarem
  };
}

function montarResumo(nota, diagnosticos, suficiente, areasSemDados) {
  const defeitos = diagnosticos.filter((x) => x.gravidade !== 'informativo');
  if (!suficiente && !defeitos.length) {
    return 'Dados insuficientes para concluir a saúde do computador: '
      + 'a nota vale só para o que foi lido e ausência de dado não é sinal de saúde.'
      + (areasSemDados.length ? ` Sem dados de: ${areasSemDados.join(', ')}.` : '');
  }
  if (!defeitos.length) {
    return `Nenhum problema encontrado nas verificações com evidência. Nota de saúde ${nota}/100.`;
  }
  const piores = defeitos.slice(0, 3).map((x) => x.nome).join('; ');
  return `${defeitos.length} ponto(s) de atenção. Nota de saúde ${nota}/100. `
    + `Principais: ${piores}.`;
}

/* Nota a partir de achados com grupo: um desconto por grupo (o maior). */
function notaComPenalidades(achados) {
  const porGrupo = new Map();
  achados.forEach((a) => {
    const pontos = PENALIDADES[a.diagnostico.gravidade] || 0;
    const atual = porGrupo.get(a.grupo);
    if (!atual || pontos > atual.pontos) {
      porGrupo.set(a.grupo, {
        grupo: a.grupo,
        nome: a.diagnostico.nome,
        componente: a.diagnostico.componente,
        gravidade: a.diagnostico.gravidade,
        pontos,
      });
    }
  });
  const penalidades = [...porGrupo.values()].filter((p) => p.pontos > 0)
    .sort((a, b) => b.pontos - a.pontos);
  const desconto = penalidades.reduce((s, p) => s + p.pontos, 0);
  return { nota: Math.max(0, Math.min(100, 100 - desconto)), penalidades };
}

/* Nota de saúde 0–100 a partir de uma lista de diagnósticos solta.
   Não empilha o mesmo fato: diagnósticos com mesmo nome+componente
   contam uma vez, e sinais do mesmo componente que descrevem o mesmo
   fato (temperatura + throttling, sinais SMART do mesmo disco,
   tela azul + eventos críticos) também descontam uma vez só. */
function calcularNotaSaude(diagnosticos) {
  const listaDiag = Array.isArray(diagnosticos) ? diagnosticos : [];
  const achados = listaDiag.map((diag) => {
    const nome = semAcento(diag && diag.nome);
    const componente = semAcento(diag && diag.componente);
    let grupo = `${nome}|${componente}`;
    if (/throttling|temperatura/.test(nome)) grupo = `termico|${componente}`;
    else if (/setores|vida util|desgaste|saude comprometida|estado operacional|disco trabalhando quente/.test(nome)) {
      grupo = `disco|${componente}`;
    } else if (/tela azul|telas azuis|eventos criticos/.test(nome)) grupo = 'eventos';
    else if (/defender|assinaturas do antivirus/.test(nome) && /desligad/.test(nome)) {
      grupo = 'defender';
    } else if (/memoria ram/.test(nome)) grupo = 'memoria';
    return {
      grupo,
      diagnostico: {
        nome: texto(diag && diag.nome) || 'diagnóstico',
        componente: texto(diag && diag.componente) || 'Computador',
        gravidade: GRAVIDADES.includes(diag && diag.gravidade)
          ? diag.gravidade : 'baixo',
      },
    };
  });
  return notaComPenalidades(achados).nota;
}

/* ================= relatórios ================= */

function preparar(coleta, opcoes = {}) {
  const resultado = (opcoes.resultado && Array.isArray(opcoes.resultado.diagnosticos))
    ? opcoes.resultado : diagnosticar(coleta, opcoes);
  const agora = dataValida(opcoes.agora) || dataValida(resultado.geradoEm) || new Date();
  return { d: resultado.coleta || normalizarColeta(coleta), resultado, agora };
}
const ND = 'Não disponível nesta coleta.';
function linha(rotulo, valor) {
  return valor === null || valor === undefined || valor === ''
    ? null : [rotulo, String(valor)];
}
function paresIdentificacao(d) {
  return [
    linha('Computador', d.identificacao.computador),
    linha('Tipo', d.identificacao.tipoPc),
    linha('Placa-mãe', d.identificacao.placaMae),
    linha('BIOS/UEFI', d.identificacao.bios),
  ].filter(Boolean);
}
function paresWindows(d) {
  const w = d.windows;
  const def = w.defender;
  const fw = w.firewall;
  return [
    linha('Versão', [w.versao, w.build ? `build ${w.build}` : null]
      .filter(Boolean).join(' · ') || null),
    linha('Arquitetura', w.arquitetura),
    linha('Último boot', dataValida(w.ultimoBoot)
      ? dataHoraBr(dataValida(w.ultimoBoot)) : w.ultimoBoot),
    linha('Plano de energia', w.planoEnergia),
    linha('Windows Defender', def
      ? (def.passivo ? 'em modo passivo (outro antivírus ativo)'
        : def.ativo === null && def.tempoReal === null ? null
          : (def.ativo === false || def.tempoReal === false)
            ? 'DESLIGADO' : 'ligado, proteção em tempo real ativa')
      : null),
    linha('Assinaturas do antivírus', def && def.assinaturas
      ? dataBr(def.assinaturas) : null),
    linha('Firewall', fw
      ? (fw.ativo === false ? 'DESLIGADO'
        : fw.ativo === true ? 'ligado'
          : [['domínio', fw.dominio], ['privado', fw.privado], ['público', fw.publico]]
            .filter(([, v]) => v !== null)
            .map(([n, v]) => `${n}: ${v ? 'ligado' : 'DESLIGADO'}`).join(' · ') || null)
      : null),
    linha('Última atualização instalada', w.ultimaAtualizacao && w.ultimaAtualizacao.data
      ? `${w.ultimaAtualizacao.codigo ? `${w.ultimaAtualizacao.codigo} em ` : ''}${dataBr(w.ultimaAtualizacao.data)}`
      : null),
    linha('Atualizações pendentes', w.atualizacoesPendentes !== null
      ? formatarNumero(w.atualizacoesPendentes) : null),
    linha('Eventos críticos registrados', w.eventosCriticos !== null
      ? formatarNumero(w.eventosCriticos) : null),
    linha('Telas azuis registradas', w.telasAzuis !== null
      ? formatarNumero(w.telasAzuis) : null),
  ].filter(Boolean);
}
function paresHardware(d) {
  const pares = [
    linha('Processador', d.cpu.nome),
    linha('Núcleos / threads', d.cpu.nucleos !== null
      ? `${formatarNumero(d.cpu.nucleos)} / ${formatarNumero(d.cpu.threads)}` : null),
    linha('Clock máximo', d.cpu.clockMaxMHz !== null
      ? `${formatarNumero(d.cpu.clockMaxMHz)} MHz` : null),
  ].filter(Boolean);
  d.gpus.forEach((g, i) => {
    pares.push(linha(`Placa de vídeo ${d.gpus.length > 1 ? i + 1 : ''}`.trim(),
      [g.nome, g.vramGB !== null ? `${formatarNumero(g.vramGB, 1)} GB VRAM` : null,
        g.driver ? `driver ${g.driver}` : null,
        g.dataDriver ? `de ${dataBr(g.dataDriver)}` : null]
        .filter(Boolean).join(' · ') || null));
  });
  if (d.bateria) {
    pares.push(linha('Bateria', [
      d.bateria.cargaPct !== null ? `carga ${formatarNumero(d.bateria.cargaPct)}%` : null,
      d.bateria.estado,
      d.bateria.ciclos !== null ? `${formatarNumero(d.bateria.ciclos)} ciclos` : null,
    ].filter(Boolean).join(' · ') || null));
  }
  return pares.filter(Boolean);
}
function paresTemperaturas(d) {
  const pares = [
    linha('Processador', d.cpu.temperaturaC !== null
      ? `${formatarNumero(d.cpu.temperaturaC, 1)} °C`
        + (d.cpu.throttling === true ? ' (throttling ativo)' : '') : null),
  ].filter(Boolean);
  d.gpus.forEach((g, i) => {
    pares.push(linha(g.nome || `Placa de vídeo ${i + 1}`,
      g.temperaturaC !== null ? `${formatarNumero(g.temperaturaC, 1)} °C`
        + (g.throttling === true ? ' (throttling ativo)' : '') : null));
  });
  d.discos.forEach((x) => {
    pares.push(linha(x.nome, x.temperaturaC !== null
      ? `${formatarNumero(x.temperaturaC, 1)} °C` : null));
  });
  d.sensoresLista.forEach((s) => {
    pares.push(linha(s.nome, s.temperaturaC !== null
      ? `${formatarNumero(s.temperaturaC, 1)} °C` : null));
  });
  return pares.filter(Boolean);
}
function linhasDiscos(d) {
  const linhas = [];
  d.discos.forEach((x) => {
    const vida = x.vidaUtilRestantePct !== null ? x.vidaUtilRestantePct
      : (x.desgastePct !== null ? 100 - x.desgastePct : null);
    linhas.push([x.nome, [
      x.tipo, x.barramento,
      x.tamanhoGB !== null ? `${formatarNumero(x.tamanhoGB, 1)} GB` : null,
      x.saude ? `saúde: ${x.saude}` : null,
      x.statusOperacional ? `estado: ${x.statusOperacional}` : null,
      vida !== null ? `vida útil restante: ${formatarNumero(vida)}%` : null,
      x.setoresRealocados !== null
        ? `setores realocados: ${formatarNumero(x.setoresRealocados)}` : null,
      x.setoresPendentes !== null
        ? `setores pendentes: ${formatarNumero(x.setoresPendentes)}` : null,
    ].filter(Boolean).join(' · ') || ND]);
  });
  d.unidades.forEach((u) => {
    linhas.push([`Unidade ${u.letra}${u.rotulo ? ` (${u.rotulo})` : ''}`,
      u.totalGB !== null && u.livreGB !== null
        ? `${formatarNumero(u.livreGB, 1)} GB livres de ${formatarNumero(u.totalGB, 1)} GB`
          + (u.livrePct !== null ? ` (${formatarNumero(u.livrePct, 1)}% livre)` : '')
        : ND]);
  });
  return linhas;
}
function paresMemoria(d) {
  const m = d.memoria;
  return [
    linha('Total instalado', m.totalGB !== null
      ? `${formatarNumero(m.totalGB, 1)} GB` : null),
    linha('Em uso na coleta', m.usadaGB !== null
      ? `${formatarNumero(m.usadaGB, 1)} GB`
        + (m.usoPct !== null ? ` (${formatarNumero(m.usoPct, 1)}%)` : '') : null),
    linha('Livre na coleta', m.livreGB !== null
      ? `${formatarNumero(m.livreGB, 1)} GB` : null),
    linha('Pentes / slots', m.modulos.length
      ? `${m.modulos.length}${m.slots ? ` de ${formatarNumero(m.slots)}` : ''}` : null),
  ].filter(Boolean);
}
function linhasRede(d) {
  return d.rede.map((r) => [r.nome, [
    r.descricao && r.descricao !== r.nome ? r.descricao : null,
    r.estado,
    r.velocidadeLink,
    r.ip ? `IP ${r.ip}` : null,
    r.gatewayInformado ? `gateway ${r.gateway || 'nenhum'}` : null,
    r.dnsInformado ? `DNS ${r.dns.length ? r.dns.join(', ') : 'nenhum'}` : null,
    r.driver ? `driver ${r.driver}` : null,
    r.dataDriver ? `de ${dataBr(r.dataDriver)}` : null,
  ].filter(Boolean).join(' · ') || ND]);
}
function recomendacoes(resultado) {
  const recs = resultado.diagnosticos
    .filter((x) => x.gravidade !== 'informativo')
    .map((x) => `${x.nome} (${x.componente}): ${x.recomendacao}`);
  if (!recs.length) {
    recs.push(resultado.cobertura.dadosSuficientes
      ? 'Nenhuma ação necessária a partir desta coleta. Continue com backup em dia e atualizações automáticas ligadas.'
      : 'Refaça a coleta com mais dados antes de concluir: ausência de dado não é sinal de saúde.');
  }
  return recs;
}
const ROTULO_GRAVIDADE = {
  critico: 'CRÍTICO', alto: 'ALTO', medio: 'MÉDIO', baixo: 'BAIXO',
  informativo: 'INFORMATIVO',
};

function gerarRelatorioTexto(coleta, opcoes = {}) {
  const { d, resultado, agora } = preparar(coleta, opcoes);
  const L = [];
  const secao = (titulo) => { L.push('', `=== ${titulo} ===`); };
  const pares = (listaPares) => {
    if (!listaPares.length) { L.push(ND); return; }
    listaPares.forEach(([r, v]) => L.push(`- ${r}: ${v}`));
  };
  L.push('RELATÓRIO DE DIAGNÓSTICO — ANALISADOR DE PC');
  secao('Identificação');
  pares(paresIdentificacao(d));
  secao('Resumo');
  L.push(`Nota de saúde: ${resultado.notaSaude}/100`);
  L.push(resultado.resumo);
  if (resultado.penalidades.length) {
    L.push('Descontos da nota (um por fato, sem empilhar o mesmo problema):');
    resultado.penalidades.forEach((p) => L.push(
      `- ${p.nome} (${p.componente}, ${ROTULO_GRAVIDADE[p.gravidade]}): -${p.pontos}`));
  }
  if (resultado.cobertura.areasSemDados.length) {
    L.push(`Áreas sem dados nesta coleta: ${resultado.cobertura.areasSemDados.join(', ')}. `
      + 'A nota vale só para o que foi lido.');
  }
  secao('Hardware');
  pares(paresHardware(d));
  secao('Windows');
  pares(paresWindows(d));
  secao('Temperaturas');
  pares(paresTemperaturas(d));
  secao('Discos');
  pares(linhasDiscos(d));
  secao('Memória');
  pares(paresMemoria(d));
  secao('Rede');
  pares(linhasRede(d));
  secao(`Problemas encontrados (${resultado.diagnosticos.length})`);
  if (!resultado.diagnosticos.length) {
    L.push(resultado.cobertura.dadosSuficientes
      ? 'Nenhum problema encontrado nas verificações com evidência.'
      : 'Nenhum problema com evidência nesta coleta — mas os dados são insuficientes para declarar o computador saudável.');
  }
  resultado.diagnosticos.forEach((x, i) => {
    L.push(`${i + 1}. [${ROTULO_GRAVIDADE[x.gravidade]}] ${x.nome} — ${x.componente} `
      + `(confiança ${x.confianca})`);
    x.evidencias.forEach((e) => L.push(`   Evidência: ${e}`));
    L.push(`   Causa provável: ${x.causaProvavel}`);
    L.push(`   Recomendação: ${x.recomendacao}`);
  });
  secao('Recomendações');
  recomendacoes(resultado).forEach((r, i) => L.push(`${i + 1}. ${r}`));
  secao('Data e hora');
  L.push(`Relatório gerado em ${dataHoraBr(agora)}.`);
  if (d.coletadoEm) L.push(`Coleta registrada em ${d.coletadoEm}.`);
  L.push('Diagnóstico somente leitura: nenhuma correção foi aplicada automaticamente.');
  return L.join('\n') + '\n';
}

function gerarRelatorioHtml(coleta, opcoes = {}) {
  const { d, resultado, agora } = preparar(coleta, opcoes);
  const e = escaparHtml;
  const tabela = (listaPares) => (listaPares.length
    ? `<table>${listaPares.map(([r, v]) => `<tr><th>${e(r)}</th><td>${e(v)}</td></tr>`).join('')}</table>`
    : `<p class="nd">${e(ND)}</p>`);
  const secaoHtml = (titulo, corpo) => `<section><h2>${e(titulo)}</h2>${corpo}</section>`;
  const corNota = resultado.notaSaude >= 85 ? '#2e9e5b'
    : resultado.notaSaude >= 65 ? '#3a7bd5'
      : resultado.notaSaude >= 45 ? '#d9a400' : '#d64545';
  const problemasHtml = resultado.diagnosticos.length
    ? resultado.diagnosticos.map((x) => `
      <article class="problema ${e(x.gravidade)}">
        <h3>${e(x.nome)} <span class="selo">${e(ROTULO_GRAVIDADE[x.gravidade])}</span></h3>
        <p class="componente">${e(x.componente)} · confiança ${e(x.confianca)}</p>
        <ul>${x.evidencias.map((ev) => `<li>${e(ev)}</li>`).join('')}</ul>
        <p><strong>Causa provável:</strong> ${e(x.causaProvavel)}</p>
        <p><strong>Recomendação:</strong> ${e(x.recomendacao)}</p>
      </article>`).join('')
    : `<p>${e(resultado.cobertura.dadosSuficientes
      ? 'Nenhum problema encontrado nas verificações com evidência.'
      : 'Nenhum problema com evidência nesta coleta — mas os dados são insuficientes para declarar o computador saudável.')}</p>`;
  const penalidadesHtml = resultado.penalidades.length
    ? `<p>Descontos da nota (um por fato, sem empilhar o mesmo problema):</p><ul>${
      resultado.penalidades.map((p) => `<li>${e(p.nome)} (${e(p.componente)}, `
        + `${e(ROTULO_GRAVIDADE[p.gravidade])}): -${e(p.pontos)}</li>`).join('')}</ul>`
    : '';
  const semDadosHtml = resultado.cobertura.areasSemDados.length
    ? `<p class="nd">Áreas sem dados nesta coleta: `
      + `${e(resultado.cobertura.areasSemDados.join(', '))}. A nota vale só para o que foi lido.</p>`
    : '';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Relatório de diagnóstico — Analisador de PC</title>
<style>
  body{font-family:system-ui,Segoe UI,Arial,sans-serif;margin:24px auto;max-width:860px;
    padding:0 16px;color:#1c2430;background:#f6f8fb;line-height:1.45}
  h1{font-size:22px} h2{font-size:17px;border-bottom:2px solid #d5dde8;padding-bottom:4px}
  section{background:#fff;border:1px solid #d5dde8;border-radius:10px;padding:14px 18px;margin:14px 0}
  table{border-collapse:collapse;width:100%} th,td{text-align:left;padding:4px 8px;vertical-align:top}
  th{width:32%;color:#44536a;font-weight:600} tr+tr{border-top:1px solid #edf1f6}
  .nota{font-size:40px;font-weight:800;color:${corNota}}
  .nd{color:#6b788c;font-style:italic}
  .problema{border-left:5px solid #9fb0c3;padding:8px 12px;margin:10px 0;background:#fbfcfe}
  .problema.critico{border-color:#d64545}.problema.alto{border-color:#e07b39}
  .problema.medio{border-color:#d9a400}.problema.baixo{border-color:#3a7bd5}
  .problema h3{margin:4px 0;font-size:15px}
  .selo{font-size:11px;background:#eef2f8;border-radius:8px;padding:2px 8px;vertical-align:middle}
  .componente{color:#44536a;margin:2px 0}
</style>
</head>
<body>
<h1>Relatório de diagnóstico — Analisador de PC</h1>
${secaoHtml('Identificação', tabela(paresIdentificacao(d)))}
${secaoHtml('Resumo', `<p><span class="nota">${e(resultado.notaSaude)}</span> / 100 — nota de saúde</p>`
    + `<p>${e(resultado.resumo)}</p>${penalidadesHtml}${semDadosHtml}`)}
${secaoHtml('Hardware', tabela(paresHardware(d)))}
${secaoHtml('Windows', tabela(paresWindows(d)))}
${secaoHtml('Temperaturas', tabela(paresTemperaturas(d)))}
${secaoHtml('Discos', tabela(linhasDiscos(d)))}
${secaoHtml('Memória', tabela(paresMemoria(d)))}
${secaoHtml('Rede', tabela(linhasRede(d)))}
${secaoHtml(`Problemas encontrados (${resultado.diagnosticos.length})`, problemasHtml)}
${secaoHtml('Recomendações',
    `<ol>${recomendacoes(resultado).map((r) => `<li>${e(r)}</li>`).join('')}</ol>`)}
${secaoHtml('Data e hora',
    `<p>Relatório gerado em ${e(dataHoraBr(agora))}.</p>`
    + (d.coletadoEm ? `<p>Coleta registrada em ${e(d.coletadoEm)}.</p>` : '')
    + '<p>Diagnóstico somente leitura: nenhuma correção foi aplicada automaticamente.</p>')}
</body>
</html>
`;
}

function gerarRelatorioJson(coleta, opcoes = {}) {
  const { d, resultado, agora } = preparar(coleta, opcoes);
  const paresObj = (listaPares) => Object.fromEntries(listaPares);
  return JSON.stringify({
    relatorio: 'diagnostico-analisador-de-pc',
    geradoEm: agora.toISOString(),
    dataHora: dataHoraBr(agora),
    coletadoEm: d.coletadoEm,
    identificacao: paresObj(paresIdentificacao(d)),
    resumo: resultado.resumo,
    notaSaude: resultado.notaSaude,
    penalidades: resultado.penalidades,
    contagemPorGravidade: resultado.contagemPorGravidade,
    cobertura: resultado.cobertura,
    hardware: paresObj(paresHardware(d)),
    windows: paresObj(paresWindows(d)),
    temperaturas: paresObj(paresTemperaturas(d)),
    discos: linhasDiscos(d).map(([nome, detalhe]) => ({ nome, detalhe })),
    memoria: paresObj(paresMemoria(d)),
    rede: linhasRede(d).map(([nome, detalhe]) => ({ nome, detalhe })),
    problemas: resultado.diagnosticos,
    recomendacoes: recomendacoes(resultado),
  }, null, 2);
}

/* Atalho: gerarRelatorio(coleta, 'texto'|'html'|'json', opcoes). */
function gerarRelatorio(coleta, formato = 'texto', opcoes = {}) {
  if (formato === 'html') return gerarRelatorioHtml(coleta, opcoes);
  if (formato === 'json') return gerarRelatorioJson(coleta, opcoes);
  return gerarRelatorioTexto(coleta, opcoes);
}

const DiagnosticoInteligente = {
  diagnosticar,
  calcularNotaSaude,
  gerarRelatorio,
  gerarRelatorioTexto,
  gerarRelatorioHtml,
  gerarRelatorioJson,
  normalizarColeta,
  escaparHtml,
  GRAVIDADES,
  PENALIDADES,
};

if (typeof module !== 'undefined' && module.exports) module.exports = DiagnosticoInteligente;
if (typeof window !== 'undefined') window.DiagnosticoInteligente = DiagnosticoInteligente;
