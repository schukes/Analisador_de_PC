'use strict';
/* Analisador de PC v2.0.9 — programa de saúde do computador.
   Painel fixo e bonito (relógio/data, tempo com ícones, mídia
   voltar/play-pause/avançar e desempenho), visão geral com cada peça
   individual e análise de problemas somente leitura.
   Saíram na v2: histórico de copiar/colar, notas, atalhos e timer. */
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const nd = '<span style="color:var(--muted)">não disponível</span>';
const val = (v, suf = '') => (v === null || v === undefined || v === '') ? nd : esc(v) + suf;
let dados = null;
let avancado = null, avancadoErro = null, testeRede = null;
let historicoMonitor = { cpu: [], ram: [], gpu: [], redeDown: [], redeUp: [], tempCpu: [], tempGpu: [] };
let historicoCpu = [], historicoRam = [];
let ultimaMetrica = null, ultimaMetricaExtra = null;
let abaAtual = 'painel';
let relogioTimer = null, tempoTimer = null;
let alertasDisco = [];
let cpuAltaDesde = null;
let fonteZoomPainel = 1;

/* Dados das funções removidas na v2 não são mais guardados. */
try {
  localStorage.removeItem('historico-copiar-colar');
  localStorage.removeItem('historico-pausado');
  localStorage.removeItem('notas-painel');
} catch {}

/* ===== Barra lateral recolhível ===== */
function aplicarBarraLateral(recolhida) {
  document.body.classList.toggle('barra-recolhida', !!recolhida);
  try { localStorage.setItem('barra-lateral-recolhida', recolhida ? '1' : '0'); } catch {}
}
function alternarBarraLateral() {
  aplicarBarraLateral(!document.body.classList.contains('barra-recolhida'));
  agendarAjustePainel();
}
aplicarBarraLateral(localStorage.getItem('barra-lateral-recolhida') === '1');
document.getElementById('btn-barra-recolher').addEventListener('click', alternarBarraLateral);
document.addEventListener('click', async (evento) => {
  if (!evento.target || evento.target.id !== 'btn-copiar-diagnostico') return;
  const aviso = document.getElementById('diagnostico-copiado');
  const caixa = document.getElementById('diagnostico-texto');
  try {
    const r = await window.pc.copiarDiagnostico();
    if (!r || !r.ok || typeof r.texto !== 'string') throw new Error('sem diagnostico');
    // v2.0.7: o diagnostico fica VISIVEL e selecionavel na tela,
    // sem depender da area de transferencia (que falhou no PC
    // real). Copiar e so um atalho: processo principal primeiro,
    // navigator.clipboard como reserva.
    if (caixa) {
      caixa.value = r.texto;
      caixa.style.display = 'block';
      caixa.focus();
      caixa.select();
    }
    let copiado = r.copiado === true;
    if (!copiado) {
      try { await navigator.clipboard.writeText(r.texto); copiado = true; } catch {}
    }
    if (aviso) aviso.textContent = copiado
      ? 'Diagnóstico copiado — é só colar na conversa. Ele também ficou na caixa abaixo.'
      : 'Não consegui copiar automaticamente, mas o diagnóstico está na caixa abaixo: selecione tudo (Ctrl+A) e copie (Ctrl+C), ou mande um print dele.';
  } catch {
    if (aviso) aviso.textContent = 'Não consegui gerar o diagnóstico agora. Tente de novo em alguns segundos.';
  }
});
document.getElementById('btn-barra-flutuante').addEventListener('click', alternarBarraLateral);
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'b' || e.key === 'B')) {
    const alvo = e.target;
    const editavel = alvo && (alvo.tagName === 'TEXTAREA' || alvo.tagName === 'INPUT' || alvo.isContentEditable);
    if (!editavel) { e.preventDefault(); alternarBarraLateral(); }
  }
});

document.querySelectorAll('#nav button').forEach(b => {
  b.addEventListener('click', () => {
    abaAtual = b.dataset.aba;
    document.querySelectorAll('#nav button').forEach(x => {
      x.classList.toggle('ativa', x === b);
      if (x === b) x.setAttribute('aria-current', 'page'); else x.removeAttribute('aria-current');
    });
    document.querySelectorAll('.secao').forEach(s => s.classList.toggle('ativa', s.id === 'aba-' + abaAtual));
    document.body.classList.toggle('painel-ativo', abaAtual === 'painel');
    desenharGraficos();
    requestAnimationFrame(ajustarPainelNaTela);
  });
});

/* ===== Preferências (somente aparência/janela/cidade) =====
   Migração: lê o formato antigo e aproveita só o que continua
   existindo (cor, fundo, fonte, imagem, transparência, sempre
   acima). Ordem/tamanhos de cartão não existem mais. */
const CORES_PRESET = [
  ['#2f7bff', 'Azul (padrão)'], ['#06b6d4', 'Ciano'], ['#1db954', 'Verde'],
  ['#8b5cf6', 'Roxo'], ['#ec4899', 'Rosa'], ['#ef4444', 'Vermelho'],
  ['#f97316', 'Laranja'], ['#eab308', 'Amarelo'],
];
const FUNDOS = {
  padrao: { bg: '#05070d', painel: '#0b101c', painel2: '#0e1626', borda: '#1b2a45' },
  'mais-escuro': { bg: '#000000', painel: '#05070c', painel2: '#080b12', borda: '#131c2e' },
  'mais-claro': { bg: '#101827', painel: '#162136', painel2: '#1b2947', borda: '#2c4066' },
};
function prefsPadrao() {
  return { destaque: '#2f7bff', fundo: 'padrao', fonte: 'normal',
    imagemFundo: null, escurecer: 72, opacidade: 100, sempreAcima: false };
}
function lerPrefs() {
  const p = prefsPadrao();
  try {
    const bruto = JSON.parse(localStorage.getItem('personalizacao-v1') || 'null');
    if (!bruto || typeof bruto !== 'object') return p;
    if (/^#[0-9a-f]{6}$/i.test(bruto.destaque || '')) p.destaque = bruto.destaque.toLowerCase();
    if (FUNDOS[bruto.fundo]) p.fundo = bruto.fundo;
    if (['pequeno', 'normal', 'grande'].includes(bruto.fonte)) p.fonte = bruto.fonte;
    if (typeof bruto.imagemFundo === 'string'
        && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(bruto.imagemFundo)
        && bruto.imagemFundo.length <= 2500000) p.imagemFundo = bruto.imagemFundo;
    const opacidade = Number(bruto.opacidade);
    if (Number.isFinite(opacidade)) p.opacidade = Math.min(100, Math.max(30, Math.round(opacidade)));
    p.sempreAcima = bruto.sempreAcima === true;
    const escurecer = Number(bruto.escurecer);
    if (Number.isFinite(escurecer)) p.escurecer = Math.min(95, Math.max(0, Math.round(escurecer)));
  } catch { /* preferência corrompida: volta ao padrão */ }
  return p;
}
let prefs = lerPrefs();
function salvarPrefs() {
  try { localStorage.setItem('personalizacao-v1', JSON.stringify(prefs)); return true; }
  catch {
    alert('Não consegui salvar a personalização: espaço de armazenamento do programa cheio. Se escolheu uma imagem de fundo muito grande, tente uma menor.');
    return false;
  }
}
function clarear(hex, fator) {
  const n = parseInt(hex.slice(1), 16);
  const canal = (v) => Math.round(v + (255 - v) * fator);
  return '#' + [canal((n >> 16) & 255), canal((n >> 8) & 255), canal(n & 255)]
    .map((v) => v.toString(16).padStart(2, '0')).join('');
}
function aplicarTema() {
  const raiz = document.documentElement.style;
  const fundo = FUNDOS[prefs.fundo] || FUNDOS.padrao;
  raiz.setProperty('--azul', prefs.destaque);
  raiz.setProperty('--azul2', clarear(prefs.destaque, 0.38));
  raiz.setProperty('--bg', fundo.bg);
  raiz.setProperty('--painel', fundo.painel);
  raiz.setProperty('--painel2', fundo.painel2);
  raiz.setProperty('--borda', fundo.borda);
  if (prefs.imagemFundo) {
    const alfa = (prefs.escurecer / 100).toFixed(2);
    document.body.style.backgroundImage =
      `linear-gradient(rgba(0,0,0,${alfa}),rgba(0,0,0,${alfa})),url("${prefs.imagemFundo}")`;
  } else document.body.style.backgroundImage = '';
}
let aparenciaAplicada = '';
function aplicarAparenciaJanela() {
  const btn = document.getElementById('btn-sempre-acima');
  if (btn) {
    btn.textContent = prefs.sempreAcima ? '📌 Sempre acima: ligado' : '📌 Sempre acima';
    btn.setAttribute('aria-pressed', prefs.sempreAcima ? 'true' : 'false');
    btn.classList.toggle('destaque', prefs.sempreAcima);
  }
  const chave = prefs.opacidade + '|' + prefs.sempreAcima;
  if (chave === aparenciaAplicada) return;
  aparenciaAplicada = chave;
  if (window.pc.janelaAparencia) {
    window.pc.janelaAparencia({ opacidade: prefs.opacidade, sempreAcima: prefs.sempreAcima }).catch(() => {});
  }
}
function aplicarPersonalizacao() {
  aplicarTema();
  fonteZoomPainel = { pequeno: 0.9, normal: 1, grande: 1.15 }[prefs.fonte] || 1;
  sincronizarPersonalizar();
  aplicarAparenciaJanela();
  requestAnimationFrame(ajustarPainelNaTela);
}

/* ===== Ajudantes de desenho ===== */
function barra(pct) {
  const n = Number(pct);
  const seguro = Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
  const classe = seguro >= 90 ? 'critico' : seguro >= 75 ? 'alerta' : '';
  return `<div class="barra"><i class="${classe}" style="width:${seguro}%"></i></div>`;
}
function atualizarBarra(id, pct) {
  const caixa = document.getElementById(id);
  if (!caixa) return;
  if (!caixa.firstElementChild) { caixa.innerHTML = barra(pct); return; }
  const n = Number(pct);
  const seguro = Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
  const i = caixa.firstElementChild.firstElementChild;
  i.style.width = seguro + '%';
  i.className = seguro >= 90 ? 'critico' : seguro >= 75 ? 'alerta' : '';
}
function pctLivre(u) {
  // Bytes exatos quando a coleta traz (v2.0.1): percentual e alerta de
  // pouco espaço não dependem mais dos GB arredondados para exibição.
  let total = Number(u && u.totalBytes), livre = Number(u && u.livreBytes);
  if (!Number.isFinite(total) || !Number.isFinite(livre) || total <= 0) {
    total = Number(u && u.totalGB); livre = Number(u && u.livreGB);
  }
  if (!Number.isFinite(total) || !Number.isFinite(livre) || total <= 0) return null;
  return Math.max(0, Math.min(100, 100 * livre / total));
}
function cartao(titulo, corpo, classe = '') {
  return `<div class="cartao ${classe}"><h3>${titulo}</h3>${corpo}</div>`;
}
function detalhe(html) { return `<div class="detalhe">${html}</div>`; }
/* Lista de especificações: pares [rótulo, valor já escapado/html]. */
function spec(pares) {
  const itens = pares.filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([rotulo, v]) => `<div><dt>${esc(rotulo)}</dt><dd>${v}</dd></div>`).join('');
  return itens ? `<dl class="spec">${itens}</dl>` : '<div class="vazio">Não disponível nesta coleta.</div>';
}
function dataBr(iso) {
  if (!iso) return null;
  const d = new Date(String(iso).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return esc(iso);
  return d.toLocaleDateString('pt-BR');
}
function idadeDias(iso) {
  if (!iso) return null;
  const d = new Date(String(iso).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return null;
  return Math.floor((Date.now() - d.getTime()) / 86400000);
}
function seloSaude(saude) {
  if (!saude) return nd;
  if (/healthy|saud/i.test(saude)) return '<span class="selo verde">Saudável</span>';
  if (/unknown|desconhec/i.test(saude)) return '<span class="selo amarelo">Não informado</span>';
  return `<span class="selo vermelho">${esc(saude)}</span>`;
}

/* ===== Análise de problemas (somente leitura, dados reais) =====
   Cada problema: gravidade, título, explicação simples e sugestão.
   Nada é corrigido automaticamente — quem decide é o usuário. */
function analisarProblemas(d) {
  const problemas = [];
  const add = (gravidade, titulo, explicacao, sugestao) =>
    problemas.push({ gravidade, titulo, explicacao, sugestao });
  const sis = d.sistema || {}, mem = d.memoria || {};
  // Coleta incompleta nao vira "saudavel": ausencia de dado e declarada.
  const faltando = [];
  if (!d.defender) faltando.push('antivírus');
  if (!(d.armazenamento.discosFisicos || []).length) faltando.push('discos');
  if (!d.processador || !d.processador.nome) faltando.push('processador');
  if (!mem.totalGB) faltando.push('memória');
  if (faltando.length) add('info', 'Coleta incompleta nesta leitura',
    `Não consegui ler: ${faltando.join(', ')}. A nota e os alertas valem só para o que foi lido — ausência de dado não é sinal de saúde.`,
    'Clique em Atualizar coleta; se persistir, pode ser permissão ou serviço do Windows parado.');
  const discos = d.armazenamento.discosFisicos || [];
  const unidades = d.armazenamento.unidades || [];

  unidades.forEach(u => {
    const livre = pctLivre(u);
    if (livre === null) return;
    if (livre < 5) add('critico', `Unidade ${u.letra} quase cheia (${Math.round(livre)}% livre)`,
      `Restam só ${u.livreGB} GB de ${u.totalGB} GB. Disco assim deixa o Windows lento, trava atualizações e pode impedir programas de abrir.`,
      'Libere espaço: esvazie a Lixeira, apague arquivos grandes que não usa e desinstale programas esquecidos (aba Programas ajuda a achar).');
    else if (livre < 10) add('atencao', `Unidade ${u.letra} com pouco espaço (${Math.round(livre)}% livre)`,
      `Restam ${u.livreGB} GB de ${u.totalGB} GB. Abaixo de 10% o Windows começa a perder fôlego.`,
      'Vale liberar alguns gigabytes para manter o sistema respirando.');
    else if (livre < 20 && u.letra === 'C:') add('info', `Unidade ${u.letra} com ${Math.round(livre)}% livre`,
      'Ainda não é problema, mas é bom ficar de olho: o disco do Windows rende melhor com folga.',
      'Nada urgente. Se for baixar algo grande, confira o espaço antes.');
  });
  discos.forEach(x => {
    if (x.saude && !/healthy|saud/i.test(x.saude)) {
      add('critico', `Disco ${x.nome} com saúde comprometida`,
        `O próprio disco reporta saúde “${x.saude}”. Isso pode ser sinal de falha a caminho.`,
        'Faça backup dos arquivos importantes agora e considere trocar o disco.');
    }
    if (x.statusOperacional && !/ok|online/i.test(x.statusOperacional)) {
      add('atencao', `Disco ${x.nome} em estado “${x.statusOperacional}”`,
        'O Windows não considera esse disco totalmente normal no momento.',
        'Confira cabos/conexão e acompanhe; se repetir, faça backup e avalie a troca.');
    }
  });
  if (discos.length && !discos.some(x => /SSD|NVMe/i.test((x.tipo || '') + ' ' + (x.barramento || '')))) {
    add('atencao', 'Nenhum SSD encontrado',
      'O computador está só com disco mecânico (HDD), que é a peça que mais segura a velocidade hoje.',
      'Trocar o disco principal por um SSD costuma ser a maior melhora possível.');
  }
  const totalRam = Number(mem.totalGB) || 0;
  const livreRam = Number(mem.livreGB);
  if (totalRam && totalRam < 8) add('atencao', `Pouca memória RAM (${totalRam} GB)`,
    'Com menos de 8 GB, abrir vários programas e abas ao mesmo tempo fica pesado.',
    'Se a placa-mãe tiver slot livre, um pente a mais resolve. Veja a aba Memória.');
  else if (totalRam && totalRam < 16) add('info', `Memória RAM de ${totalRam} GB`,
    'Funciona, mas 16 GB é o confortável para o uso atual.',
    'Nada urgente; considere ampliar se sentir travamentos com muitos programas abertos.');
  if (totalRam && Number.isFinite(livreRam) && livreRam / totalRam < 0.08) {
    add('atencao', 'Memória quase toda ocupada na coleta',
      `Só ${mem.livreGB} GB livres de ${mem.totalGB} GB no momento da coleta. Memória cheia faz o PC usar o disco como apoio e ficar lento.`,
      'Feche programas que não está usando e veja na aba Processos quem mais consome.');
  }
  const modulos = mem.modulos || [];
  const velocidades = [...new Set(modulos.map(m => m.velocidadeConfiguradaMHz || m.velocidadeMHz).filter(Boolean))];
  if (velocidades.length > 1) add('info', 'Pentes de memória com velocidades diferentes',
    `Os pentes estão rodando a ${velocidades.join(' e ')} MHz. O conjunto anda na velocidade do mais lento.`,
    'Nada grave. Numa próxima compra, prefira pentes iguais.');
  if (mem.slots && modulos.length && modulos.length < mem.slots && totalRam < 16) {
    add('info', `Há slot de memória livre (${modulos.length} de ${mem.slots} usados)`,
      'Dá para ampliar a RAM sem trocar o que já tem.',
      'Um pente compatível da mesma velocidade é o caminho mais barato.');
  }

  const qtdInicio = (d.inicializacao || []).length;
  if (qtdInicio > 12) add('atencao', `${qtdInicio} programas abrem junto com o Windows`,
    'Muita coisa abrindo na partida atrasa o PC ficar pronto e consome memória o dia todo.',
    'No Gerenciador de Tarefas, aba “Aplicativos de inicialização”, desative o que não precisa abrir junto. A lista está na aba Inicialização daqui.');
  else if (qtdInicio > 7) add('info', `${qtdInicio} programas na inicialização`,
    'Não é exagero, mas costuma ter coisa aí que não precisa abrir junto.',
    'Vale revisar a aba Inicialização e desligar o desnecessário no Gerenciador de Tarefas.');

  const def = sis.defender;
  if (def && !def.passivo && typeof def.ativo === 'boolean') {
    if (!def.ativo || !def.tempoReal) add('critico', 'Proteção do Windows Defender desligada',
      'Sem a proteção em tempo real, vírus e arquivos maliciosos entram sem ninguém barrar.',
      'Reative em Configurações → Privacidade e segurança → Segurança do Windows → Proteção contra vírus e ameaças.');
    const idadeAssinatura = idadeDias(def.assinaturas);
    if (idadeAssinatura !== null && idadeAssinatura > 7) add('atencao',
      `Assinaturas do antivírus com ${idadeAssinatura} dias`,
      `A última atualização das definições de vírus foi em ${dataBr(def.assinaturas)}. Antivírus desatualizado não reconhece ameaças novas.`,
      'Abra Segurança do Windows e clique em verificar atualizações de proteção.');
    const idadeVerificacao = idadeDias(def.ultimaVerificacaoRapida);
    if (idadeVerificacao !== null && idadeVerificacao > 30) add('info',
      `Última verificação rápida do Defender há ${idadeVerificacao} dias`,
      'Faz tempo que o antivírus não faz uma varredura, mesmo rápida.',
      'Rode uma verificação rápida em Segurança do Windows quando tiver um tempinho.');
  }
  const idadeUpdate = idadeDias(sis.ultimaAtualizacao && sis.ultimaAtualizacao.data);
  if (idadeUpdate !== null && idadeUpdate > 60) add('atencao',
    `Windows sem atualização há ${idadeUpdate} dias`,
    `A última atualização instalada foi ${sis.ultimaAtualizacao.codigo || ''} em ${dataBr(sis.ultimaAtualizacao.data)}. Atualizações trazem correções de segurança importantes.`,
    'Abra Configurações → Windows Update e clique em “Verificar se há atualizações”.');
  else if (idadeUpdate !== null && idadeUpdate > 35) add('info',
    `Última atualização do Windows há ${idadeUpdate} dias`,
    'Pode ser só o ciclo mensal, mas vale conferir se não há algo pendente.',
    'Uma olhada rápida no Windows Update resolve a dúvida.');

  const anoDriver = (data) => {
    const idade = idadeDias(data);
    return idade === null ? null : Math.floor(idade / 365);
  };
  (d.gpus || []).forEach(g => {
    const anos = anoDriver(g.dataDriver);
    if (anos !== null && anos >= 3) add('info', `Driver de vídeo antigo (${g.nome})`,
      `O driver instalado é de ${dataBr(g.dataDriver)} (versão ${g.driver || 'não informada'}). Driver velho pode causar travamento em jogo e vídeo.`,
      'Atualize pelo site do fabricante da placa (NVIDIA, AMD ou Intel) ou pelo Windows Update opcional.');
  });
  (d.rede || []).forEach(r => {
    const anos = anoDriver(r.dataDriver);
    if (anos !== null && anos >= 5) add('info', `Driver de rede antigo (${r.nome})`,
      `O driver do adaptador ${r.descricao || r.nome} é de ${dataBr(r.dataDriver)}.`,
      'Se a internet anda instável, atualizar esse driver pode ajudar.');
  });
  (d.dispositivosProblema || []).forEach(x => {
    add('atencao', `Dispositivo com problema: ${x.nome}`,
      `O Windows marca esse dispositivo com código de erro ${x.codigoErro}. Geralmente é driver faltando ou com defeito.`,
      'Abra o Gerenciador de Dispositivos, ache o item com triângulo amarelo e tente atualizar o driver.');
  });
  const temp = Number(d.processador && d.processador.temperaturaC);
  if (Number.isFinite(temp) && temp > 0) {
    if (temp >= 90) add('critico', `Processador muito quente (${temp} °C)`,
      'Temperatura nessa faixa faz o processador reduzir a velocidade para se proteger e encurta a vida útil.',
      'Confira poeira nas ventoinhas, pasta térmica e se o gabinete ventila bem.');
    else if (temp >= 80) add('atencao', `Processador quente (${temp} °C)`,
      'Está acima do confortável. Em uso pesado pode passar a limitar a velocidade.',
      'Limpeza de poeira e troca de pasta térmica costumam resolver.');
  }
  if (sis.planoEnergia && /economia|power saver/i.test(sis.planoEnergia)) {
    add('info', `Plano de energia em “${sis.planoEnergia}”`,
      'Esse plano segura o desempenho para economizar energia.',
      'Em PC ligado na tomada, “Equilibrado” ou “Alto desempenho” responde melhor.');
  }
  const top = (d.processos.topMemoria || [])[0];
  if (top && totalRam && top.memoriaMB > totalRam * 1024 * 0.35) {
    add('info', `${top.nome} usando muita memória agora`,
      `São ${top.memoriaMB} MB em ${top.instancias} instância(s) no momento da coleta.`,
      'Se não estiver usando, fechar libera um bom pedaço de RAM.');
  }
  const idadeBoot = idadeDias(sis.ultimoBoot);
  if (idadeBoot !== null && idadeBoot >= 14) add('info',
    `Computador ligado há ${idadeBoot} dias sem reiniciar`,
    'Muito tempo sem reiniciar acumula atualização pendente e programa travado em segundo plano.',
    'Uma reiniciada de vez em quando faz bem — e instala o que estiver pendente.');
  if (d.bateria && d.bateria.cargaPct !== null && d.bateria.cargaPct !== undefined && Number.isFinite(Number(d.bateria.cargaPct)) && d.bateria.cargaPct <= 20
      && !/carregando|charging/i.test(d.bateria.estado || '')) {
    add('info', `Bateria em ${d.bateria.cargaPct}%`,
      'A bateria está baixa e não parece estar carregando.',
      'Conecte o carregador para não desligar no meio do uso.');
  }
  const ordem = { critico: 0, atencao: 1, info: 2 };
  return problemas.sort((a, b) => ordem[a.gravidade] - ordem[b.gravidade]);
}
function notaSaude(problemas) {
  let nota = 100;
  problemas.forEach(p => {
    nota -= p.gravidade === 'critico' ? 22 : p.gravidade === 'atencao' ? 10 : 3;
  });
  return Math.max(0, Math.min(100, nota));
}
function avaliar(d) {
  const problemas = analisarProblemas(d);
  const recs = problemas.slice(0, 4).map(p => [
    p.gravidade === 'critico' || p.gravidade === 'atencao' ? 'atencao' : '',
    `<b>${esc(p.titulo)}.</b> ${esc(p.sugestao)}`,
  ]);
  if (!problemas.length) recs.push(['ok', 'Nenhum problema encontrado nas verificações automáticas. Computador saudável.']);
  else if (problemas.length > 4) recs.push(['', `E mais ${problemas.length - 4} ponto(s) na aba Análise de problemas.`]);
  return { nota: notaSaude(problemas), recs, problemas };
}

/* ===== Tempo (Open-Meteo) com ícones ===== */
const CONDICOES = {0:'Céu limpo',1:'Predominantemente limpo',2:'Parcialmente nublado',3:'Nublado',
  45:'Neblina',48:'Neblina com geada',51:'Garoa leve',53:'Garoa',55:'Garoa forte',
  56:'Garoa congelante',57:'Garoa congelante forte',
  61:'Chuva leve',63:'Chuva',65:'Chuva forte',66:'Chuva congelante',67:'Chuva congelante forte',
  71:'Neve leve',73:'Neve',75:'Neve forte',77:'Grãos de neve',
  80:'Pancadas leves',81:'Pancadas de chuva',82:'Pancadas fortes',
  85:'Pancadas de neve',86:'Pancadas de neve fortes',
  95:'Tempestade',96:'Tempestade com granizo',99:'Tempestade com granizo forte'};
function iconeTempo(codigo, dia = true) {
  const c = Number(codigo);
  if (c === 0) return dia ? '☀️' : '🌙';
  if (c === 1) return dia ? '🌤️' : '🌙';
  if (c === 2) return dia ? '⛅' : '☁️';
  if (c === 3) return '☁️';
  if (c === 45 || c === 48) return '🌫️';
  if (c >= 51 && c <= 57) return '🌦️';
  if ((c >= 61 && c <= 67) || (c >= 80 && c <= 82)) return '🌧️';
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return '🌨️';
  if (c >= 95) return '⛈️';
  return '🌡️';
}
async function fetchComTimeout(url, ms) {
  const controle = new AbortController();
  const timer = setTimeout(() => controle.abort(), ms);
  try { return await fetch(url, { signal: controle.signal }); }
  finally { clearTimeout(timer); }
}
function cidadeTempo() {
  const padrao = { nome: 'Arapongas/PR', lat: -23.415, lon: -51.425 };
  try {
    const c = JSON.parse(localStorage.getItem('cidade-tempo'));
    if (c && Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lon))
        && Math.abs(Number(c.lat)) <= 90 && Math.abs(Number(c.lon)) <= 180) {
      return { nome: String(c.nome || padrao.nome), lat: Number(c.lat), lon: Number(c.lon) };
    }
  } catch {}
  return padrao;
}
let tempoGeracao = 0;
async function carregarTempo(forcar) {
  const corpo = document.getElementById('tempo-corpo');
  if (!corpo) return;
  const geracao = ++tempoGeracao;
  const cidade = cidadeTempo();
  const tituloCidade = document.getElementById('tempo-cidade');
  if (tituloCidade) tituloCidade.textContent = cidade.nome;
  const chaveCache = 'tempo-cache-' + cidade.lat + ',' + cidade.lon;
  const lerCache = () => {
    try { return JSON.parse(localStorage.getItem(chaveCache) || 'null'); }
    catch { return null; }
  };
  const cache = lerCache();
  if (!forcar && cache && Date.now() - cache.quando < 30 * 60 * 1000) {
    mostrarTempo(cache.dados); return;
  }
  try {
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + encodeURIComponent(cidade.lat) +
      '&longitude=' + encodeURIComponent(cidade.lon) +
      '&current=temperature_2m,relative_humidity_2m,weather_code,is_day&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
      '&timezone=auto&forecast_days=4';
    const resp = await fetchComTimeout(url, 10000);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const dadosTempo = await resp.json();
    if (geracao !== tempoGeracao) return;
    try { localStorage.setItem(chaveCache, JSON.stringify({ quando: Date.now(), dados: dadosTempo })); } catch {}
    mostrarTempo(dadosTempo);
  } catch (e) {
    if (geracao !== tempoGeracao) return;
    if (cache && cache.dados) { mostrarTempo(cache.dados, cache.quando); return; }
    corpo.innerHTML = '<div class="vazio">🌐 Sem conexão para buscar a previsão agora. Assim que a internet voltar, ela atualiza sozinha.</div>';
  }
}
function mostrarTempo(d, cacheDe) {
  const corpo = document.getElementById('tempo-corpo'); if (!corpo) return;
  const atual = (d && d.current) || {}, diario = (d && d.daily) || {};
  const num = (v) => Number.isFinite(Number(v)) && v !== null && v !== undefined ? Math.round(Number(v)) : null;
  const tempAtual = num(atual.temperature_2m);
  const minHoje = Array.isArray(diario.temperature_2m_min) ? num(diario.temperature_2m_min[0]) : null;
  const maxHoje = Array.isArray(diario.temperature_2m_max) ? num(diario.temperature_2m_max[0]) : null;
  if (tempAtual === null || minHoje === null || maxHoje === null) {
    corpo.innerHTML = '<div class="vazio">A previsão veio incompleta agora. Ela tenta de novo sozinha em alguns minutos.</div>';
    return;
  }
  const chuva = (arr, i) => Array.isArray(arr) && num(arr[i]) !== null ? num(arr[i]) + '%' : '–';
  const diaAgora = atual.is_day === undefined ? true : Number(atual.is_day) === 1;
  const dias = (Array.isArray(diario.time) ? diario.time : []).slice(1, 4).map((data, i) => {
    const idx = i + 1;
    const nomeDia = new Date(data + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short' });
    const min = num(diario.temperature_2m_min && diario.temperature_2m_min[idx]);
    const max = num(diario.temperature_2m_max && diario.temperature_2m_max[idx]);
    const codigo = diario.weather_code && diario.weather_code[idx];
    return `<div class="tempo-dia" title="${esc(CONDICOES[codigo] || '')}">
      <div class="dia">${esc(nomeDia)}</div>
      <div class="icone">${iconeTempo(codigo, true)}</div>
      <div class="temps">${min ?? '–'}° a ${max ?? '–'}°</div>
      <div class="chuva">💧 ${chuva(diario.precipitation_probability_max, idx)}</div>
    </div>`;
  }).join('');
  let idadeCache = '';
  if (cacheDe) {
    const minutos = Math.max(1, Math.round((Date.now() - cacheDe) / 60000));
    idadeCache = `<div class="tempo-fonte">Mostrando a última previsão salva, de ${minutos >= 120 ? Math.round(minutos / 60) + ' h' : minutos + ' min'} atrás (sem conexão no momento).</div>`;
  }
  corpo.innerHTML = `
    <div class="tempo-atual">
      <div class="tempo-icone" title="${esc(CONDICOES[atual.weather_code] || '')}">${iconeTempo(atual.weather_code, diaAgora)}</div>
      <div>
        <div class="tempo-temp">${tempAtual}<small>°C agora</small></div>
        <div class="tempo-cond">${esc(CONDICOES[atual.weather_code] || 'Condição não informada')}</div>
        <div class="tempo-detalhe">Hoje: ${minHoje}° a ${maxHoje}° · 💧 chuva ${chuva(diario.precipitation_probability_max, 0)} · umidade ${num(atual.relative_humidity_2m) ?? '–'}%</div>
      </div>
    </div>
    <div class="tempo-dias">${dias}</div>
    ${idadeCache}`;
}

/* ===== O que está tocando agora ===== */
function mostrarMidia(midia) {
  const titulo = document.getElementById('midia-titulo');
  const detalheEl = document.getElementById('midia-detalhe');
  if (!titulo || !detalheEl) return;
  const m = (midia && typeof midia === 'object') ? midia : { estado: 'nada' };
  if (m.estado === 'erro') {
    titulo.textContent = 'Não consegui ler o que está tocando';
    detalheEl.textContent = 'Os botões de voltar, play/pausa e avançar continuam funcionando.';
    return;
  }
  if (!m.titulo || m.estado === 'nada') {
    titulo.textContent = 'Nada tocando agora';
    detalheEl.textContent = 'Quando algo estiver reproduzindo, aparece aqui.';
    return;
  }
  titulo.textContent = (m.estado === 'tocando' ? '▶ ' : '⏸ ') + m.titulo;
  const partes = [];
  if (m.artista) partes.push(m.artista);
  if (m.aplicativo) partes.push(m.aplicativo);
  partes.push(m.estado === 'tocando' ? 'tocando agora' : m.estado === 'pausado' ? 'pausado' : 'parado');
  detalheEl.textContent = partes.join(' · ');
}

/* ===== Painel fixo: ajuste de escala para caber sem rolagem =====
   O desenho é fixo; só a escala muda. Mede a altura/largura naturais
   e escolhe a maior escala (pode passar de 1 em tela grande) que
   cabe na área livre. Janela pequena continua funcionando. */
let ajustandoPainel = false;
function ajustarPainelNaTela() {
  const grade = document.getElementById('painel-fixo');
  const secao = document.getElementById('aba-painel');
  const main = document.getElementById('conteudo');
  if (!grade || !secao || !main || ajustandoPainel) return;
  document.body.classList.toggle('painel-ativo', secao.classList.contains('ativa'));
  if (!secao.classList.contains('ativa')) return;
  ajustandoPainel = true;
  try {
    const topo = secao.querySelector('.painel-topo');
    const alerta = document.getElementById('alerta-painel');
    const estiloMain = getComputedStyle(main);
    const alturaExtra = (topo ? topo.offsetHeight + 12 : 0)
      + (alerta && alerta.style.display !== 'none' && alerta.offsetHeight ? alerta.offsetHeight + 12 : 0);
    const disponivelH = main.clientHeight
      - parseFloat(estiloMain.paddingTop) - parseFloat(estiloMain.paddingBottom) - alturaExtra;
    const disponivelW = main.clientWidth
      - parseFloat(estiloMain.paddingLeft) - parseFloat(estiloMain.paddingRight);
    if (disponivelH < 200 || disponivelW < 300) return;
    // Mede em duas passadas (a escala muda a quebra de linha).
    let escala = 1;
    for (let passada = 0; passada < 3; passada++) {
      grade.style.zoom = String(fonteZoomPainel * escala);
      grade.style.height = 'auto';
      const naturalH = grade.scrollHeight;
      const naturalW = grade.scrollWidth;
      if (!naturalH || !naturalW) break;
      const nova = Math.min(1.6,
        disponivelH / (fonteZoomPainel * naturalH),
        disponivelW / (fonteZoomPainel * naturalW));
      if (Math.abs(nova - escala) < 0.01) { escala = nova; break; }
      escala = nova;
    }
    const zoomFinal = fonteZoomPainel * escala;
    grade.style.zoom = String(zoomFinal);
    grade.style.height = (disponivelH / zoomFinal) + 'px';
    grade.dataset.escala = escala.toFixed(3);
    const aviso = document.getElementById('aviso-escala');
    if (aviso) {
      const mostrar = escala < 0.62;
      aviso.style.display = mostrar ? 'block' : 'none';
      if (mostrar) aviso.textContent = 'Painel reduzido para caber na tela sem rolagem. '
        + 'Recolha a barra lateral (◀) ou aumente a janela para deixar maior.';
    }
    main.scrollTop = 0;
  } finally { ajustandoPainel = false; }
}
let timerAjustePainel = null;
function agendarAjustePainel() {
  clearTimeout(timerAjustePainel);
  timerAjustePainel = setTimeout(ajustarPainelNaTela, 120);
}
window.addEventListener('resize', agendarAjustePainel);

function atualizarAlertas() {
  const caixa = document.getElementById('alerta-painel');
  if (!caixa) return;
  const itens = [...alertasDisco];
  if (cpuAltaDesde && Date.now() - cpuAltaDesde > 60000) {
    itens.push('⚠ CPU acima de 90% há mais de um minuto. Veja a aba Processos.');
  }
  const mudou = caixa.textContent !== itens.join(' ');
  caixa.style.display = itens.length ? 'block' : 'none';
  caixa.textContent = itens.join(' ');
  if (mudou) agendarAjustePainel();
}

function iniciarPainel(d) {
  if (relogioTimer) clearInterval(relogioTimer);
  if (tempoTimer) clearInterval(tempoTimer);
  const relogio = () => {
    const agora = new Date();
    const r = document.getElementById('relogio');
    if (r) {
      const hh = String(agora.getHours()).padStart(2, '0');
      const mm = String(agora.getMinutes()).padStart(2, '0');
      const ss = String(agora.getSeconds()).padStart(2, '0');
      r.innerHTML = `${hh}:${mm}<small> :${ss}</small>`;
    }
    const dt = document.getElementById('data-hoje');
    if (dt) {
      const texto = agora.toLocaleDateString('pt-BR',
        { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      dt.textContent = texto.charAt(0).toUpperCase() + texto.slice(1);
    }
  };
  relogio(); relogioTimer = setInterval(relogio, 1000);

  document.getElementById('btn-tela-cheia').addEventListener('click', () => window.pc.telaCheia());
  const btnSempre = document.getElementById('btn-sempre-acima');
  btnSempre.addEventListener('click', () => {
    prefs.sempreAcima = !prefs.sempreAcima;
    salvarPrefs();
    aplicarPersonalizacao();
  });
  document.getElementById('btn-personalizar').addEventListener('click', () => {
    document.querySelector('[data-aba="personalizar"]').click();
  });
  document.querySelectorAll('[data-acao]').forEach(b => b.addEventListener('click', async () => {
    const status = document.getElementById('acao-status');
    const r = await window.pc.acao(b.dataset.acao);
    status.textContent = (r && r.ok)
      ? 'Controla o que estiver tocando no Windows.'
      : ((r && r.erro) || 'Não consegui executar.');
  }));

  carregarTempo(false);
  tempoTimer = setInterval(() => carregarTempo(false), 30 * 60 * 1000);

  alertasDisco = [];
  (d.armazenamento.unidades || []).forEach(u => {
    const livre = pctLivre(u);
    if (livre !== null && livre < 10) {
      alertasDisco.push(`⚠ Unidade ${u.letra} quase cheia: só ${u.livreGB} GB livres (${Math.round(livre)}%).`);
    }
  });
  atualizarAlertas();
  if (ultimaMetricaExtra && ultimaMetricaExtra.midia) mostrarMidia(ultimaMetricaExtra.midia);
}

/* ===== Desenho das telas ===== */
function secaoPainel(d) {
  const cpu = d.processador;
  return `
  <section class="secao${abaAtual === 'painel' ? ' ativa' : ''}" id="aba-painel">
    <div class="painel-topo">
      <h1>Painel</h1>
      <div class="descricao">Saúde do computador em tempo real.</div>
      <button class="botao secundario" id="btn-sempre-acima" aria-pressed="false" title="Deixa esta janela por cima das outras. Clique de novo para desligar.">📌 Sempre acima</button>
      <button class="botao secundario" id="btn-tela-cheia">⛶ Tela cheia</button>
      <button class="botao" id="btn-personalizar">🎨 Personalizar</button>
      <div class="aviso-escala" id="aviso-escala" style="display:none"></div>
    </div>
    <div class="alerta" id="alerta-painel"></div>
    <div class="painel-fixo" id="painel-fixo">
      <div class="cartao area-relogio"><h3>🕐 Agora</h3>
        <div class="relogio" id="relogio">--:--</div>
        <div class="data" id="data-hoje"></div>
      </div>
      <div class="cartao area-tempo"><h3>🌦️ Tempo — <span id="tempo-cidade">Arapongas/PR</span></h3>
        <div id="tempo-corpo"><div class="vazio">Carregando previsão…</div></div>
        <div class="tempo-fonte">Fonte: Open-Meteo · cidade alterável em Personalizar · atualiza a cada 30 min.</div>
      </div>
      <div class="cartao area-midia"><h3>🎵 Mídia</h3>
        <div class="midia-agora">
          <div class="midia-titulo" id="midia-titulo">Nada tocando agora</div>
          <div class="detalhe" id="midia-detalhe">Quando algo estiver reproduzindo, aparece aqui.</div>
        </div>
        <div class="midia-controles">
          <button data-acao="midia-anterior" aria-label="Voltar (faixa anterior)" title="Voltar">⏮</button>
          <button data-acao="midia-play" class="play" aria-label="Play ou pausa" title="Play / pausa">⏯</button>
          <button data-acao="midia-proxima" aria-label="Avançar (próxima faixa)" title="Avançar">⏭</button>
        </div>
        <div class="detalhe" id="acao-status" style="text-align:center">Controla o que estiver tocando no Windows.</div>
      </div>
      <div class="cartao area-desempenho"><h3>📊 Desempenho do computador</h3>
        <div class="desemp">
          <div class="desemp-linha">
            <div class="desemp-topo"><span class="desemp-nome">Processador</span><span class="desemp-valor"><span id="p-cpu">–</span><small>%</small></span></div>
            <div id="p-cpu-barra"></div>
            <div class="detalhe">${val(cpu.nome)} · Temperatura (zona térmica): <b id="p-temp">${cpu.temperaturaC ? cpu.temperaturaC + ' °C' : 'não disponível'}</b><br><span id="p-cpu-fonte">Fonte da medição: –</span></div>
          </div>
          <div class="desemp-linha">
            <div class="desemp-topo"><span class="desemp-nome">Memória RAM</span><span class="desemp-valor"><span id="p-ram">–</span><small>%</small></span></div>
            <div id="p-ram-barra"></div>
            <div class="detalhe" id="p-ram-texto">–</div>
          </div>
          <div class="desemp-linha">
            <div class="desemp-topo"><span class="desemp-nome">Placa de vídeo</span><span class="desemp-valor"><span id="p-gpu">–</span><small>% uso</small></span></div>
            <div id="p-gpu-barra"></div>
            <div class="detalhe">${d.gpus.length ? val(d.gpus[0].nome) : 'Não disponível nesta coleta.'}</div>
          </div>
          <div class="desemp-linha">
            <div class="desemp-topo"><span class="desemp-nome">Rede</span><span class="desemp-valor desemp-rede">⬇ <span id="p-down">–</span> · ⬆ <span id="p-up">–</span></span></div>
            <div class="detalhe">Média dos últimos segundos nos adaptadores físicos ativos.</div>
          </div>
          <div class="desemp-linha">
            <div class="desemp-topo"><span class="desemp-nome">Discos — espaço livre</span></div>
            <div class="detalhe">Espaço na última coleta (botão Atualizar coleta renova).</div>
            ${d.armazenamento.unidades.length ? d.armazenamento.unidades.map(u => {
                const livre = pctLivre(u);
                const pct = livre === null ? 0 : Math.round(100 - livre);
                const pouco = livre !== null && livre < 10;
                return `<div class="desemp-disco"><div class="detalhe"><b>${esc(u.letra)}</b> ${esc(u.rotulo || '')} — ${val(u.livreGB)} GB livres de ${val(u.totalGB)} GB${pouco ? ' <span class="selo vermelho">⚠ pouco espaço</span>' : ''}</div>${barra(pct)}</div>`;
              }).join('') : '<div class="vazio">Não disponível nesta coleta.</div>'}
          </div>
        </div>
      </div>
    </div>
  </section>`;
}

function cartaoComponente(titulo, nome, pares) {
  return `<div class="cartao componente"><h3>${esc(titulo)}</h3>
    <div class="nome-peca">${nome}</div>${spec(pares)}</div>`;
}
function componentesIndividuais(d) {
  const cpu = d.processador, mem = d.memoria, sis = d.sistema;
  const tiposRam = {20:'DDR',21:'DDR2',24:'DDR3',26:'DDR4',34:'DDR5'};
  const partes = [];
  partes.push(cartaoComponente('Processador', val(cpu.nome), [
    ['Marca', val(cpu.fabricante)],
    ['Núcleos / threads', cpu.nucleos ? `${cpu.nucleos} / ${val(cpu.threads)}` : null],
    ['Clock atual', val(cpu.clockAtualMHz, ' MHz')],
    ['Clock máximo', val(cpu.clockMaxMHz, ' MHz')],
    ['Cache L2', cpu.cacheL2KB ? (cpu.cacheL2KB / 1024).toFixed(1) + ' MB' : null],
    ['Cache L3', cpu.cacheL3KB ? (cpu.cacheL3KB / 1024).toFixed(1) + ' MB' : null],
    ['Soquete', val(cpu.soquete)],
    ['Arquitetura', val(cpu.arquitetura)],
    ['Virtualização', cpu.virtualizacao === null || cpu.virtualizacao === undefined ? null
      : cpu.virtualizacao ? 'Ativada no firmware' : 'Desativada no firmware'],
    ['Temperatura (zona térmica)', cpu.temperaturaC ? cpu.temperaturaC + ' °C' : 'não disponível (o Windows não expõe a leitura neste PC)'],
  ]));
  partes.push(cartaoComponente('Placa-mãe e computador',
    val([sis.fabricantePc, sis.modeloPc].filter(Boolean).join(' ') || null), [
    ['Placa-mãe (marca)', val(sis.placaMaeFabricante)],
    ['Placa-mãe (modelo)', val(sis.placaMaeModelo)],
    ['Versão da placa', val(sis.placaMaeVersao)],
    ['BIOS/UEFI (marca)', val(sis.biosFabricante)],
    ['BIOS/UEFI (versão)', val(sis.biosVersao)],
    ['Data da BIOS', dataBr(sis.biosData)],
    ['Tipo de computador', val(sis.tipoPc)],
  ]));
  (mem.modulos || []).forEach((m, i) => {
    partes.push(cartaoComponente(`Memória RAM — pente ${i + 1}`,
      `${val(m.capacidadeGB)} GB ${tiposRam[m.tipo] ? tiposRam[m.tipo] : ''} ${m.fabricante ? '· ' + esc(m.fabricante) : ''}`, [
      ['Slot', val(m.slot)],
      ['Banco', val(m.banco)],
      ['Marca', val(m.fabricante)],
      ['Modelo da peça', val(m.modeloPeca)],
      ['Capacidade', val(m.capacidadeGB, ' GB')],
      ['Tipo', tiposRam[m.tipo] || null],
      ['Velocidade do pente', val(m.velocidadeMHz, ' MHz')],
      ['Velocidade rodando', val(m.velocidadeConfiguradaMHz, ' MHz')],
      ['Tensão', m.tensaoV ? m.tensaoV + ' V' : null],
      ['Formato', val(m.formato)],
    ]));
  });
  if (!(mem.modulos || []).length) {
    partes.push(cartaoComponente('Memória RAM', `${val(mem.totalGB)} GB no total`, [
      ['Total instalado', val(mem.totalGB, ' GB')],
      ['Livre na coleta', val(mem.livreGB, ' GB')],
      ['Slots na placa-mãe', val(mem.slots)],
    ]));
  }
  (d.gpus || []).forEach((g, i) => {
    partes.push(cartaoComponente(`Placa de vídeo${d.gpus.length > 1 ? ' ' + (i + 1) : ''}`, val(g.nome), [
      ['Marca', val(g.fabricante)],
      ['Processador de vídeo', val(g.processadorVideo)],
      ['Memória de vídeo (VRAM)', val(g.vramGB, ' GB')],
      ['Driver (versão)', val(g.driver)],
      ['Driver (data)', dataBr(g.dataDriver)],
      ['Resolução atual', val(g.resolucao)],
      ['Cores', g.bitsCor ? g.bitsCor + ' bits' : null],
      ['Estado', val(g.estado)],
    ]));
  });
  (d.armazenamento.discosFisicos || []).forEach((x, i) => {
    partes.push(cartaoComponente(`Disco físico ${i + 1}`, val(x.nome), [
      ['Marca', val(x.fabricante)],
      ['Modelo', val(x.modelo)],
      ['Tipo', val(x.tipo)],
      ['Barramento', val(x.barramento)],
      ['Capacidade', val(x.tamanhoGB, ' GB')],
      ['Saúde', seloSaude(x.saude)],
      ['Estado operacional', val(x.statusOperacional)],
      ['Firmware', val(x.firmware)],
      ['Rotação', x.rotacaoRpm ? x.rotacaoRpm + ' rpm' : null],
    ]));
  });
  (d.rede || []).forEach((r, i) => {
    partes.push(cartaoComponente(`Rede — adaptador ${i + 1}`, val(r.descricao || r.nome), [
      ['Nome da conexão', val(r.nome)],
      ['Marca/modelo', val(r.descricao)],
      ['Estado', val(r.estado)],
      ['Velocidade do link', val(r.velocidadeLink)],
      ['Tipo de mídia', val(r.tipoMidia)],
      ['Driver (versão)', val(r.driver)],
      ['Driver (data)', dataBr(r.dataDriver)],
    ]));
  });
  (d.audio || []).forEach((a, i) => {
    partes.push(cartaoComponente(`Áudio — dispositivo ${i + 1}`, val(a.nome), [
      ['Marca', val(a.fabricante)],
      ['Estado', val(a.estado)],
    ]));
  });
  (d.monitores || []).forEach((m, i) => {
    partes.push(cartaoComponente(`Monitor ${i + 1}`, val(m.nome), [
      ['Marca', val(m.fabricante)],
      ['Estado', val(m.estado)],
    ]));
  });
  if (d.bateria) {
    partes.push(cartaoComponente('Bateria', val(d.bateria.nome || 'Bateria do notebook'), [
      ['Carga', d.bateria.cargaPct === null || d.bateria.cargaPct === undefined ? null : d.bateria.cargaPct + '%'],
      ['Estado', val(d.bateria.estado)],
      ['Tempo estimado restante', d.bateria.minutosRestantes ? d.bateria.minutosRestantes + ' min' : null],
    ]));
  }
  return partes.join('');
}

function secaoGeral(d, av) {
  const sis = d.sistema, mem = d.memoria;
  const circ = 2 * Math.PI * 52;
  const corNota = av.nota >= 85 ? 'var(--verde)' : av.nota >= 65 ? 'var(--azul2)' : av.nota >= 45 ? 'var(--amarelo)' : 'var(--vermelho)';
  const estiloRec = { atencao: 'background:rgba(255,194,51,.07);border-color:rgba(255,194,51,.35)',
    ok: 'background:rgba(47,214,122,.07);border-color:rgba(47,214,122,.3)',
    '': 'background:color-mix(in srgb,var(--azul) 7%,transparent);border-color:color-mix(in srgb,var(--azul2) 25%,transparent)' };
  return `
  <section class="secao${abaAtual === 'geral' ? ' ativa' : ''}" id="aba-geral">
    <h1>Visão geral</h1>
    <div class="descricao">${esc(sis.windows || 'Computador')}${sis.versaoWindows ? ' · versão ' + esc(sis.versaoWindows) : ''} · coletado em ${esc(d.coletadoEm)} · somente leitura. Abaixo, cada peça do computador com todas as informações coletadas.</div>
    <div class="acoes">
      <button class="botao" id="btn-exportar">Exportar relatório (.txt)</button>
      <button class="botao secundario" id="btn-atualizar">Atualizar coleta</button>
      <button class="botao secundario" id="btn-ver-problemas">⚕ Ver análise de problemas</button>
    </div>
    <div class="topo-geral">
      <div class="cartao"><h3>Saúde do PC</h3>
        <div class="nota-wrap">
          <div class="anel">
            <svg width="118" height="118"><circle cx="59" cy="59" r="52" fill="none" stroke="#16233c" stroke-width="10"/>
            <circle cx="59" cy="59" r="52" fill="none" stroke="${corNota}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${circ}" stroke-dashoffset="${circ * (1 - av.nota / 100)}"/></svg>
            <div class="valor"><b>${av.nota}</b><span>de 100</span></div>
          </div>
          <ul style="list-style:none;display:flex;flex-direction:column;gap:9px;flex:1;min-width:240px">
            ${av.recs.map(r => `<li style="font-size:13.5px;line-height:1.5;padding:11px 13px;border-radius:11px;border:1px solid;${estiloRec[r[0]] || estiloRec['']}">${r[1]}</li>`).join('')}
          </ul>
        </div>
      </div>
      <div class="cartao"><h3>Uso ao vivo</h3>
        <div class="grande"><span id="cpu-agora">–</span><small>% CPU</small></div>
        <canvas class="grafico" id="graf-cpu"></canvas>
        <div class="detalhe" id="geral-fonte">Fonte da medição: –</div><div class="detalhe" style="margin-top:12px">Memória: <b id="ram-agora">–</b> · total ${val(mem.totalGB)} GB em ${(mem.modulos || []).length || '–'} pente(s), ${val(mem.slots)} slot(s)</div>
        <canvas class="grafico" id="graf-ram" style="height:56px"></canvas>
      </div>
    </div>
    <h2 style="font-size:18px;margin:22px 0 12px">Cada peça, individualmente</h2>
    ${componentesIndividuais(d)}
    <div class="cartao componente"><h3>Unidades de disco (volumes)</h3>
      ${d.armazenamento.unidades.length ? `<table><tr><th>Unidade</th><th>Rótulo</th><th>Sistema</th><th>Total</th><th>Livre</th><th style="width:24%">Uso</th></tr>
      ${d.armazenamento.unidades.map(u => { const pct = pctLivre(u) === null ? 0 : Math.round(100 - pctLivre(u));
        return `<tr><td><b>${esc(u.letra)}</b></td><td>${val(u.rotulo)}</td><td>${val(u.sistemaArquivos)}</td><td>${val(u.totalGB)} GB</td><td>${val(u.livreGB)} GB</td><td>${barra(pct)}<div class="detalhe">${pct}% usado</div></td></tr>`; }).join('')}</table>`
      : '<div class="vazio">Não disponível nesta coleta.</div>'}
    </div>
  </section>`;
}

function secaoProblemas(d, av) {
  const problemas = av.problemas;
  const conta = (g) => problemas.filter(p => p.gravidade === g).length;
  const rotulo = { critico: ['🔴', 'Crítico', 'vermelho'], atencao: ['🟠', 'Atenção', 'amarelo'], info: ['🔵', 'Informação', 'azul'] };
  return `
  <section class="secao${abaAtual === 'problemas' ? ' ativa' : ''}" id="aba-problemas">
    <h1>⚕ Análise de problemas</h1>
    <div class="descricao">Verificação automática e <b>somente leitura</b> com base nos dados reais coletados em ${esc(d.coletadoEm)}. Ela mostra o problema, explica em português simples e sugere o que fazer — <b>nenhuma correção é aplicada sozinha</b>; quem decide é você. Nota de saúde atual: <b>${av.nota}/100</b>.</div>
    <div class="acoes"><button class="botao secundario" id="btn-atualizar-problemas">Atualizar coleta e analisar de novo</button></div>
    <div class="resumo-problemas">
      <div class="caixa"><b style="color:var(--vermelho)">${conta('critico')}</b><span class="detalhe">críticos</span></div>
      <div class="caixa"><b style="color:var(--amarelo)">${conta('atencao')}</b><span class="detalhe">de atenção</span></div>
      <div class="caixa"><b style="color:var(--azul2)">${conta('info')}</b><span class="detalhe">informações</span></div>
      <div class="caixa"><b>${av.nota}</b><span class="detalhe">nota de saúde</span></div>
    </div>
    ${problemas.length ? problemas.map(p => `
      <div class="problema ${p.gravidade}">
        <div class="icone">${rotulo[p.gravidade][0]}</div>
        <div>
          <h4>${esc(p.titulo)} <span class="selo ${rotulo[p.gravidade][2]}">${rotulo[p.gravidade][1]}</span></h4>
          <p>${esc(p.explicacao)}</p>
          <p style="margin-top:6px"><b>O que fazer:</b> ${esc(p.sugestao)}</p>
        </div>
      </div>`).join('')
    : `<div class="problema ok"><div class="icone">✅</div><div>
        <h4>Nenhum problema encontrado</h4>
        <p>Nas verificações automáticas — espaço em disco, saúde dos discos, memória, inicialização, antivírus, atualizações, drivers, dispositivos e temperatura (quando há leitura) — está tudo bem. Computador saudável. 🎉</p>
      </div></div>`}
    ${diagnosticosInteligentesHtml(d, av)}
    <div class="detalhe" style="margin-top:14px">O que é verificado: espaço livre e saúde dos discos, SSD presente, quantidade e ocupação da memória, pentes e slots, programas na inicialização, Defender ligado e atualizado, idade da última atualização do Windows, drivers de vídeo/rede antigos, dispositivos com erro, temperatura do processador (só se o Windows expuser a leitura), plano de energia, processo consumindo muita memória, tempo sem reiniciar e bateria baixa.</div>
  </section>`;
}

function outrasSecoes(d) {
  const cpu = d.processador, mem = d.memoria, sis = d.sistema;
  const tiposRam = {20:'DDR',21:'DDR2',24:'DDR3',26:'DDR4',34:'DDR5'};
  const processador = `
  <section class="secao${abaAtual === 'processador' ? ' ativa' : ''}" id="aba-processador">
    <h1>Processador</h1><div class="descricao">Uso ao vivo e especificações lidas do hardware.</div>
    ${cartaoComponente('Processador', val(cpu.nome), [
      ['Marca', val(cpu.fabricante)],
      ['Núcleos / threads', cpu.nucleos ? `${cpu.nucleos} / ${val(cpu.threads)}` : null],
      ['Clock atual', val(cpu.clockAtualMHz, ' MHz')],
      ['Clock máximo', val(cpu.clockMaxMHz, ' MHz')],
      ['Cache L2', cpu.cacheL2KB ? (cpu.cacheL2KB / 1024).toFixed(1) + ' MB' : null],
      ['Cache L3', cpu.cacheL3KB ? (cpu.cacheL3KB / 1024).toFixed(1) + ' MB' : null],
      ['Soquete', val(cpu.soquete)],
      ['Arquitetura', val(cpu.arquitetura)],
      ['Virtualização', cpu.virtualizacao === null || cpu.virtualizacao === undefined ? null
        : cpu.virtualizacao ? 'Ativada no firmware' : 'Desativada no firmware'],
      ['Temperatura (zona térmica)', cpu.temperaturaC ? cpu.temperaturaC + ' °C' : 'não disponível (o Windows não expõe a leitura neste PC)'],
    ])}
    <div class="cartao"><h3>Uso do processador (ao vivo)</h3><div class="detalhe" id="nucleos-fonte">Fonte da medição: –</div><div class="nucleos" id="nucleos"></div><div class="detalhe" id="diagnostico-coletor" style="margin-top:10px"></div><button class="botao secundario" id="btn-copiar-diagnostico" style="margin-top:10px">Mostrar diagnóstico das métricas</button><div class="detalhe" id="diagnostico-copiado" style="margin-top:6px"></div><textarea id="diagnostico-texto" readonly rows="14" spellcheck="false" style="display:none;width:100%;margin-top:10px;box-sizing:border-box;background:var(--painel2,#0e1626);color:var(--texto,#e8eefc);border:1px solid var(--borda,#1b2a45);border-radius:10px;padding:10px;font-family:Consolas,monospace;font-size:12px;line-height:1.5;resize:vertical"></textarea></div>
  </section>`;

  const memoria = `
  <section class="secao${abaAtual === 'memoria' ? ' ativa' : ''}" id="aba-memoria">
    <h1>Memória</h1><div class="descricao">Cada pente instalado, slots e uso ao vivo.</div>
    <div class="grade" style="margin-bottom:14px">
      ${cartao('Total instalado', `<div class="grande">${val(mem.totalGB)} <small>GB</small></div>${detalhe(`Slots na placa-mãe: <b>${val(mem.slots)}</b> · pentes instalados: <b>${(mem.modulos || []).length || '–'}</b> · livre na coleta: <b>${val(mem.livreGB)} GB</b>`)}`)}
      ${cartao('Uso ao vivo', `<div class="grande"><span id="ram-pct">–</span><small>%</small></div><div id="ram-barra"></div>${detalhe('<span id="ram-texto">–</span>')}`)}
    </div>
    ${(mem.modulos || []).length ? mem.modulos.map((m, i) =>
      cartaoComponente(`Pente ${i + 1}`, `${val(m.capacidadeGB)} GB ${tiposRam[m.tipo] || ''} ${m.fabricante ? '· ' + esc(m.fabricante) : ''}`, [
        ['Slot', val(m.slot)], ['Banco', val(m.banco)], ['Marca', val(m.fabricante)],
        ['Modelo da peça', val(m.modeloPeca)], ['Capacidade', val(m.capacidadeGB, ' GB')],
        ['Tipo', tiposRam[m.tipo] || null],
        ['Velocidade do pente', val(m.velocidadeMHz, ' MHz')],
        ['Velocidade rodando', val(m.velocidadeConfiguradaMHz, ' MHz')],
        ['Tensão', m.tensaoV ? m.tensaoV + ' V' : null], ['Formato', val(m.formato)],
      ])).join('')
    : '<div class="cartao"><div class="vazio">Detalhes dos pentes não disponíveis nesta coleta.</div></div>'}
  </section>`;

  const video = `
  <section class="secao${abaAtual === 'video' ? ' ativa' : ''}" id="aba-video">
    <h1>Placa de vídeo</h1><div class="descricao">GPU, memória de vídeo e driver instalado.</div>
    ${(d.gpus || []).length ? d.gpus.map((g, i) =>
      cartaoComponente(`Placa de vídeo${d.gpus.length > 1 ? ' ' + (i + 1) : ''}`, val(g.nome), [
        ['Marca', val(g.fabricante)], ['Processador de vídeo', val(g.processadorVideo)],
        ['Memória de vídeo (VRAM)', val(g.vramGB, ' GB')],
        ['Driver (versão)', val(g.driver)], ['Driver (data)', dataBr(g.dataDriver)],
        ['Resolução atual', val(g.resolucao)],
        ['Cores', g.bitsCor ? g.bitsCor + ' bits' : null], ['Estado', val(g.estado)],
      ])).join('')
    : '<div class="cartao"><div class="vazio">Não disponível nesta coleta.</div></div>'}
  </section>`;

  const armazenamento = `
  <section class="secao${abaAtual === 'armazenamento' ? ' ativa' : ''}" id="aba-armazenamento">
    <h1>Armazenamento</h1><div class="descricao">Cada disco físico com marca, modelo e saúde, e o espaço livre por unidade.</div>
    ${(d.armazenamento.discosFisicos || []).length ? d.armazenamento.discosFisicos.map((x, i) =>
      cartaoComponente(`Disco físico ${i + 1}`, val(x.nome), [
        ['Marca', val(x.fabricante)], ['Modelo', val(x.modelo)], ['Tipo', val(x.tipo)],
        ['Barramento', val(x.barramento)], ['Capacidade', val(x.tamanhoGB, ' GB')],
        ['Saúde', seloSaude(x.saude)], ['Estado operacional', val(x.statusOperacional)],
        ['Firmware', val(x.firmware)], ['Rotação', x.rotacaoRpm ? x.rotacaoRpm + ' rpm' : null],
      ])).join('')
    : '<div class="cartao componente"><div class="vazio">Não disponível nesta coleta.</div></div>'}
    <div class="cartao"><h3>Unidades</h3>
      ${d.armazenamento.unidades.length ? `<table><tr><th>Unidade</th><th>Rótulo</th><th>Sistema</th><th>Total</th><th>Livre</th><th style="width:26%">Uso</th></tr>
      ${d.armazenamento.unidades.map(u => { const pct = pctLivre(u) === null ? 0 : Math.round(100 - pctLivre(u));
        return `<tr><td><b>${esc(u.letra)}</b></td><td>${val(u.rotulo)}</td><td>${val(u.sistemaArquivos)}</td><td>${val(u.totalGB)} GB</td><td>${val(u.livreGB)} GB</td><td>${barra(pct)}<div class="detalhe">${pct}% usado</div></td></tr>`; }).join('')}</table>`
      : '<div class="vazio">Não disponível nesta coleta.</div>'}
    </div>
  </section>`;

  const def = sis.defender;
  const sistema = `
  <section class="secao${abaAtual === 'sistema' ? ' ativa' : ''}" id="aba-sistema">
    <h1>Sistema</h1><div class="descricao">Windows, placa-mãe, BIOS, energia, segurança, rede e atualizações.</div>
    ${cartaoComponente('Windows', val(sis.windows), [
      ['Versão', val(sis.versaoWindows)], ['Build', val(sis.build)],
      ['Arquitetura', val(sis.arquitetura)], ['Último boot', val(sis.ultimoBoot)],
      ['Ligado há', '<span id="uptime">–</span>'],
      ['Plano de energia', val(sis.planoEnergia)],
      ['Última atualização', sis.ultimaAtualizacao
        ? `${esc(sis.ultimaAtualizacao.codigo || '')} em ${dataBr(sis.ultimaAtualizacao.data) || nd}` : null],
      sis.plataformaTeste ? ['Ambiente de teste', esc(sis.plataformaTeste)] : [null, null],
    ])}
    ${cartaoComponente('Computador e placa-mãe',
      val([sis.fabricantePc, sis.modeloPc].filter(Boolean).join(' ') || null), [
      ['Marca do computador', val(sis.fabricantePc)], ['Modelo', val(sis.modeloPc)],
      ['Tipo', val(sis.tipoPc)],
      ['Placa-mãe (marca)', val(sis.placaMaeFabricante)],
      ['Placa-mãe (modelo)', val(sis.placaMaeModelo)],
      ['Versão da placa', val(sis.placaMaeVersao)],
      ['BIOS/UEFI (marca)', val(sis.biosFabricante)],
      ['BIOS/UEFI (versão)', val(sis.biosVersao)],
      ['Data da BIOS', dataBr(sis.biosData)],
    ])}
    ${cartaoComponente('Segurança (Windows Defender)',
      def ? (def.passivo ? 'Outro antivírus no comando (Defender passivo)'
        : def.ativo && def.tempoReal ? 'Ativo, proteção em tempo real ligada' : 'Verificar proteção') : nd, [
      ['Antivírus ativo', def ? (def.ativo ? 'Sim' : 'Não') : null],
      ['Proteção em tempo real', def ? (def.tempoReal ? 'Ligada' : 'Desligada') : null],
      ['Assinaturas atualizadas em', def ? val(def.assinaturas) : null],
      ['Última verificação rápida', def ? val(def.ultimaVerificacaoRapida) : null],
      ['Modo', def ? (def.passivo ? 'Passivo (outro antivírus manda)' : 'Normal') : null],
    ])}
    ${(d.rede || []).map((r, i) => cartaoComponente(`Rede — adaptador ${i + 1}`, val(r.descricao || r.nome), [
      ['Nome da conexão', val(r.nome)], ['Marca/modelo', val(r.descricao)],
      ['Estado', val(r.estado)], ['Velocidade do link', val(r.velocidadeLink)],
      ['Tipo de mídia', val(r.tipoMidia)], ['Driver (versão)', val(r.driver)],
      ['Driver (data)', dataBr(r.dataDriver)],
    ])).join('')}
    ${(d.dispositivosProblema || []).length ? `<div class="cartao componente"><h3>Dispositivos com problema</h3>
      <table><tr><th>Dispositivo</th><th>Código de erro</th></tr>
      ${d.dispositivosProblema.map(x => `<tr><td><b>${esc(x.nome)}</b></td><td>${val(x.codigoErro)}</td></tr>`).join('')}</table></div>` : ''}
  </section>`;

  const inicializacao = `
  <section class="secao${abaAtual === 'inicializacao' ? ' ativa' : ''}" id="aba-inicializacao">
    <h1>Inicialização</h1><div class="descricao">Programas que abrem junto com o Windows (${d.inicializacao.length}). Quanto menos, mais rápido o PC fica pronto. Esta tela só mostra — para desativar, use o Gerenciador de Tarefas, aba “Aplicativos de inicialização”.</div>
    <div class="cartao">${d.inicializacao.length ? `<table><tr><th>Programa</th><th>Origem</th></tr>
      ${d.inicializacao.map(i => `<tr><td><b>${esc(i.nome)}</b></td><td style="color:var(--muted);font-size:12px">${esc(i.local || '')}</td></tr>`).join('')}</table>`
      : '<div class="vazio">Nenhum programa de inicialização encontrado nesta coleta.</div>'}</div>
  </section>`;

  const processos = `
  <section class="secao${abaAtual === 'processos' ? ' ativa' : ''}" id="aba-processos">
    <h1>Processos</h1><div class="descricao">Quem mais usa memória e CPU no momento da coleta${d.processos.total ? ` (${d.processos.total} processos no total)` : ''}. Agrupado por programa.</div>
    <div class="grade">
      <div class="cartao"><h3>Mais memória agora</h3>
        ${d.processos.topMemoria.length ? `<table><tr><th>Programa</th><th>Instâncias</th><th>Memória</th></tr>
        ${d.processos.topMemoria.map(p => `<tr><td><b>${esc(p.nome)}</b></td><td>${p.instancias}</td><td>${p.memoriaMB} MB</td></tr>`).join('')}</table>`
        : '<div class="vazio">Não disponível nesta coleta.</div>'}</div>
      <div class="cartao"><h3>Mais CPU desde o boot</h3>
        ${d.processos.topCpu.length ? `<table><tr><th>Programa</th><th>Instâncias</th><th>CPU acumulada</th></tr>
        ${d.processos.topCpu.map(p => `<tr><td><b>${esc(p.nome)}</b></td><td>${p.instancias}</td><td>${p.cpuSegundos >= 3600 ? (p.cpuSegundos / 3600).toFixed(1) + ' h' : p.cpuSegundos >= 60 ? Math.round(p.cpuSegundos / 60) + ' min' : p.cpuSegundos + ' s'}</td></tr>`).join('')}</table>`
        : '<div class="vazio">Não disponível nesta coleta.</div>'}</div>
    </div>
  </section>`;

  const servicos = `
  <section class="secao${abaAtual === 'servicos' ? ' ativa' : ''}" id="aba-servicos">
    <h1>Serviços</h1><div class="descricao">Serviços automáticos em execução (${d.servicosAutomaticos.length}). Somente leitura: nada é parado ou alterado aqui.</div>
    <input class="busca" id="busca-servicos" aria-label="Buscar serviço" placeholder="Buscar serviço…">
    <div class="cartao"><div class="lista" id="lista-servicos">${d.servicosAutomaticos.map(s => `<div>${esc(s)}</div>`).join('') || '<div class="vazio">Não disponível nesta coleta.</div>'}</div></div>
  </section>`;

  const programas = `
  <section class="secao${abaAtual === 'programas' ? ' ativa' : ''}" id="aba-programas">
    <h1>Programas instalados</h1><div class="descricao">${d.programas.length} programas encontrados. Útil para achar o que você não usa mais — a desinstalação continua sendo feita nas Configurações do Windows.</div>
    <input class="busca" id="busca-programas" aria-label="Buscar programa" placeholder="Buscar programa…">
    <div class="cartao">${d.programas.length ? `<table id="tabela-programas"><tr><th>Programa</th><th>Versão</th><th>Fabricante</th><th>Instalado em</th><th>Tamanho aprox.</th></tr>
      ${d.programas.map(p => `<tr><td><b>${esc(p.nome)}</b></td><td>${val(p.versao)}</td><td>${val(p.fabricante)}</td><td>${dataBr(p.dataInstalacao) || nd}</td><td>${p.tamanhoMB ? p.tamanhoMB + ' MB' : nd}</td></tr>`).join('')}</table>`
      : '<div class="vazio">Não disponível nesta coleta.</div>'}</div>
  </section>`;

  return processador + memoria + video + armazenamento + sistema
    + inicializacao + processos + servicos + programas;
}

function secaoPersonalizar() {
  return `
  <section class="secao${abaAtual === 'personalizar' ? ' ativa' : ''}" id="aba-personalizar">
    <h1>Personalizar</h1>
    <div class="descricao">Tudo aqui muda na hora e fica salvo neste computador. O Painel tem desenho fixo — aqui você muda cor, fundo, fonte, cidade do tempo e o comportamento da janela.</div>
    <div class="grade">
      <div class="cartao"><h3>🌦️ Cidade da previsão do tempo</h3>
        <div class="detalhe">Cidade atual: <b id="cidade-atual"></b> (padrão: Arapongas/PR)</div>
        <div class="campo-cidade">
          <input id="cidade-busca" aria-label="Cidade da previsão do tempo" placeholder="Nome da cidade (ex.: Londrina)">
          <button class="botao secundario" id="cidade-trocar">Buscar</button>
        </div>
        <div class="mini-botoes"><button id="cidade-padrao">Voltar para Arapongas/PR</button></div>
        <div class="detalhe" id="cidade-status">A previsão vem do Open-Meteo e atualiza a cada 30 min.</div>
      </div>
      <div class="cartao"><h3>Cor de destaque</h3>
        <div class="cores" id="cores-preset"></div>
        <div class="detalhe">Ou escolha qualquer cor:</div>
        <div class="opcoes-linha">
          <input type="color" id="cor-livre" aria-label="Cor de destaque livre">
          <span class="detalhe" id="cor-atual"></span>
        </div>
      </div>
      <div class="cartao"><h3>Fundo do tema escuro</h3>
        <div class="opcoes-linha">
          <label class="opcao"><input type="radio" name="fundo" value="mais-escuro"> Mais escuro</label>
          <label class="opcao"><input type="radio" name="fundo" value="padrao"> Padrão</label>
          <label class="opcao"><input type="radio" name="fundo" value="mais-claro"> Mais claro</label>
        </div>
        <div class="detalhe">Continua tema escuro — só muda o quanto o fundo é preto.</div>
      </div>
      <div class="cartao"><h3>Tamanho da fonte do painel</h3>
        <div class="opcoes-linha">
          <label class="opcao"><input type="radio" name="fonte" value="pequeno"> Pequeno</label>
          <label class="opcao"><input type="radio" name="fonte" value="normal"> Normal</label>
          <label class="opcao"><input type="radio" name="fonte" value="grande"> Grande</label>
        </div>
        <div class="detalhe">Vale para o Painel. “Grande” ajuda a ler de longe.</div>
      </div>
      <div class="cartao"><h3>Janela transparente e sempre acima</h3>
        <div class="detalhe">Opacidade da janela: <b id="opacidade-valor"></b></div>
        <input type="range" id="opacidade" min="30" max="100" step="5" style="width:100%" aria-label="Opacidade da janela">
        <div class="detalhe">100% é o normal. Diminuindo, dá para ver o que está atrás — mas o texto também fica transparente. O mínimo é 30% para a janela não sumir.</div>
        <div class="opcoes-linha">
          <label class="opcao"><input type="checkbox" id="sempre-acima"> 📌 Sempre acima das outras janelas</label>
          <button class="botao secundario" id="janela-normal">Voltar ao normal</button>
        </div>
        <div class="detalhe">Janela pequena, transparente e por cima das outras. Fica salvo e volta assim ao abrir.</div>
      </div>
      <div class="cartao"><h3>Iniciar com o Windows</h3>
        <div class="opcoes-linha">
          <label class="opcao"><input type="checkbox" id="chk-iniciar"> Abrir o Analisador junto com o Windows</label>
        </div>
        <div class="detalhe">Vem desligado. Ligando, o programa já abre quando o PC liga.</div>
      </div>
      <div class="cartao"><h3>Imagem de fundo</h3>
        <div class="detalhe">Escolha uma imagem sua. Ela fica só neste computador, atrás dos cartões.</div>
        <div class="mini-botoes">
          <label class="opcao" for="imagem-fundo" style="cursor:pointer">🖼 Escolher imagem…</label>
          <input type="file" id="imagem-fundo" accept="image/png,image/jpeg,image/webp" hidden>
          <button id="imagem-remover">Remover imagem</button>
        </div>
        <div id="imagem-previa"></div>
        <div class="detalhe" style="margin-top:12px">Escurecer a imagem: <b id="escurecer-valor"></b></div>
        <input type="range" id="escurecer" min="0" max="95" step="1" style="width:100%" aria-label="Escurecer imagem de fundo">
        <div class="detalhe">Mais escuro = texto mais fácil de ler.</div>
      </div>
    </div>
    <div class="acoes" style="margin-top:18px">
      <button class="botao secundario" id="btn-restaurar-padrao">↺ Restaurar padrão</button>
      <button class="botao" id="btn-ver-painel">Ver o painel</button>
    </div>
  </section>`;
}

function sincronizarPersonalizar() {
  const cores = document.getElementById('cores-preset');
  if (!cores) return;
  cores.innerHTML = CORES_PRESET.map(([hex, nome]) =>
    `<button type="button" class="cor-preset${prefs.destaque === hex ? ' selecionada' : ''}" data-cor="${hex}" title="${nome}" aria-label="Cor ${nome}" style="background:${hex}"></button>`).join('');
  cores.querySelectorAll('[data-cor]').forEach((b) => b.addEventListener('click', () => {
    prefs.destaque = b.dataset.cor; salvarPrefs(); aplicarPersonalizacao();
  }));
  const livre = document.getElementById('cor-livre');
  if (livre) livre.value = prefs.destaque;
  const atual = document.getElementById('cor-atual');
  if (atual) atual.textContent = 'Cor atual: ' + prefs.destaque.toUpperCase();
  document.querySelectorAll('input[name="fundo"]').forEach((r) => { r.checked = r.value === prefs.fundo; });
  document.querySelectorAll('input[name="fonte"]').forEach((r) => { r.checked = r.value === prefs.fonte; });
  const opacidade = document.getElementById('opacidade');
  if (opacidade) opacidade.value = prefs.opacidade;
  const opValor = document.getElementById('opacidade-valor');
  if (opValor) opValor.textContent = prefs.opacidade + '%';
  const sempreAcima = document.getElementById('sempre-acima');
  if (sempreAcima) sempreAcima.checked = prefs.sempreAcima;
  const escurecer = document.getElementById('escurecer');
  if (escurecer) escurecer.value = prefs.escurecer;
  const escValor = document.getElementById('escurecer-valor');
  if (escValor) escValor.textContent = prefs.escurecer + '%';
  const cidadeAtual = document.getElementById('cidade-atual');
  if (cidadeAtual) cidadeAtual.textContent = cidadeTempo().nome;
  const previa = document.getElementById('imagem-previa');
  if (previa) {
    previa.innerHTML = prefs.imagemFundo
      ? `<img class="miniatura-fundo" alt="Prévia da imagem de fundo" src="${prefs.imagemFundo}">`
      : '<div class="detalhe">Nenhuma imagem escolhida.</div>';
  }
}

function ligarPersonalizacao() {
  const verPainel = document.getElementById('btn-ver-painel');
  if (verPainel) verPainel.addEventListener('click', () => {
    document.querySelector('[data-aba="painel"]').click();
  });
  const restaurar = document.getElementById('btn-restaurar-padrao');
  if (restaurar) restaurar.addEventListener('click', () => {
    if (!confirm('Restaurar a aparência ao padrão? Isso desfaz cor, fundo, fonte, imagem de fundo, transparência e sempre-acima. A cidade do tempo continua a que você escolheu.')) return;
    prefs = prefsPadrao();
    salvarPrefs();
    aplicarPersonalizacao();
  });
  const livre = document.getElementById('cor-livre');
  if (livre) livre.addEventListener('input', () => {
    if (/^#[0-9a-f]{6}$/i.test(livre.value)) {
      prefs.destaque = livre.value.toLowerCase(); salvarPrefs(); aplicarPersonalizacao();
    }
  });
  document.querySelectorAll('input[name="fundo"]').forEach((r) => r.addEventListener('change', () => {
    prefs.fundo = r.value; salvarPrefs(); aplicarPersonalizacao();
  }));
  document.querySelectorAll('input[name="fonte"]').forEach((r) => r.addEventListener('change', () => {
    prefs.fonte = r.value; salvarPrefs(); aplicarPersonalizacao();
  }));
  const opacidadeEl = document.getElementById('opacidade');
  if (opacidadeEl) opacidadeEl.addEventListener('input', () => {
    prefs.opacidade = Math.min(100, Math.max(30, Number(opacidadeEl.value) || 100));
    salvarPrefs(); aplicarPersonalizacao();
  });
  const sempreAcimaEl = document.getElementById('sempre-acima');
  if (sempreAcimaEl) sempreAcimaEl.addEventListener('change', () => {
    prefs.sempreAcima = sempreAcimaEl.checked; salvarPrefs(); aplicarPersonalizacao();
  });
  const janelaNormal = document.getElementById('janela-normal');
  if (janelaNormal) janelaNormal.addEventListener('click', () => {
    prefs.opacidade = 100; prefs.sempreAcima = false;
    salvarPrefs(); aplicarPersonalizacao();
  });
  const chk = document.getElementById('chk-iniciar');
  if (chk) {
    window.pc.iniciarComWindows().then(v => { chk.checked = !!v; }).catch(() => {});
    chk.addEventListener('change', async () => {
      try { chk.checked = !!(await window.pc.iniciarComWindows(chk.checked)); }
      catch { chk.checked = !chk.checked; }
    });
  }
  const trocarCidade = async () => {
    const entrada = document.getElementById('cidade-busca');
    const status = document.getElementById('cidade-status');
    const nome = entrada.value.trim();
    if (!nome) return;
    status.textContent = 'Buscando cidade…';
    try {
      const resp = await fetchComTimeout('https://geocoding-api.open-meteo.com/v1/search?name=' +
        encodeURIComponent(nome) + '&count=5&language=pt&format=json', 10000);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const r = await resp.json();
      if (!r.results || !r.results.length) {
        status.textContent = 'Cidade não encontrada. Confira o nome e tente de novo.';
        return;
      }
      const c = r.results.find((x) => x.country_code === 'BR') || r.results[0];
      const nomeCidade = c.name + (c.admin1 ? '/' + c.admin1 : '');
      localStorage.setItem('cidade-tempo', JSON.stringify(
        { nome: nomeCidade, lat: c.latitude, lon: c.longitude }));
      entrada.value = '';
      status.textContent = 'Cidade alterada para ' + nomeCidade + '. A previsão do Painel já usa a nova cidade.';
      sincronizarPersonalizar();
      carregarTempo(true);
    } catch { status.textContent = 'Sem conexão para buscar a cidade agora.'; }
  };
  const btnCidade = document.getElementById('cidade-trocar');
  if (btnCidade) btnCidade.addEventListener('click', trocarCidade);
  const entradaCidade = document.getElementById('cidade-busca');
  if (entradaCidade) entradaCidade.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') trocarCidade();
  });
  const cidadePadrao = document.getElementById('cidade-padrao');
  if (cidadePadrao) cidadePadrao.addEventListener('click', () => {
    try { localStorage.removeItem('cidade-tempo'); } catch {}
    document.getElementById('cidade-status').textContent =
      'Cidade de volta para Arapongas/PR.';
    sincronizarPersonalizar();
    carregarTempo(true);
  });
  const escurecer = document.getElementById('escurecer');
  if (escurecer) escurecer.addEventListener('input', () => {
    prefs.escurecer = Number(escurecer.value);
    salvarPrefs(); aplicarTema();
    const v = document.getElementById('escurecer-valor');
    if (v) v.textContent = prefs.escurecer + '%';
  });
  const removerImagem = document.getElementById('imagem-remover');
  if (removerImagem) removerImagem.addEventListener('click', () => {
    prefs.imagemFundo = null; salvarPrefs(); aplicarPersonalizacao();
  });
  const arquivo = document.getElementById('imagem-fundo');
  if (arquivo) arquivo.addEventListener('change', () => {
    const f = arquivo.files && arquivo.files[0];
    arquivo.value = '';
    if (!f) return;
    if (!/^image\/(png|jpeg|webp)$/.test(f.type)) {
      alert('Escolha uma imagem PNG, JPG ou WebP.');
      return;
    }
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => {
      try {
        const escala = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
        const tela = document.createElement('canvas');
        tela.width = Math.max(1, Math.round(img.naturalWidth * escala));
        tela.height = Math.max(1, Math.round(img.naturalHeight * escala));
        tela.getContext('2d').drawImage(img, 0, 0, tela.width, tela.height);
        prefs.imagemFundo = tela.toDataURL('image/jpeg', 0.82);
        if (!salvarPrefs()) prefs.imagemFundo = null;
        aplicarPersonalizacao();
      } catch { alert('Não consegui usar essa imagem. Tente outra.'); }
      finally { URL.revokeObjectURL(url); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); alert('Não consegui ler essa imagem. Tente outra.'); };
    img.src = url;
  });
  sincronizarPersonalizar();
}

function renderizar(d) {
  const av = avaliar(d);
  $('#conteudo').innerHTML = secaoPainel(d) + secaoGeral(d, av) + secoesV3(d, av) + secaoProblemas(d, av)
    + outrasSecoes(d) + secaoPersonalizar();
  ligarSecoesV3(d, av);
  document.querySelectorAll('#nav button').forEach(b => {
    b.classList.toggle('ativa', b.dataset.aba === abaAtual);
    if (b.dataset.aba === abaAtual) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  document.body.classList.toggle('painel-ativo', abaAtual === 'painel');
  const filtrar = (inputId, seletorItens) => {
    const inp = $(inputId); if (!inp) return;
    inp.addEventListener('input', () => {
      const normalizar = (t) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const termo = normalizar(inp.value);
      document.querySelectorAll(seletorItens).forEach(el => {
        el.style.display = normalizar(el.textContent).includes(termo) ? '' : 'none';
      });
    });
  };
  filtrar('#busca-servicos', '#lista-servicos div');
  filtrar('#busca-programas', '#tabela-programas tr:not(:first-child)');
  document.getElementById('btn-atualizar').addEventListener('click', carregar);
  document.getElementById('btn-atualizar-problemas').addEventListener('click', carregar);
  document.getElementById('btn-ver-problemas').addEventListener('click', () => {
    document.querySelector('[data-aba="problemas"]').click();
  });
  document.getElementById('btn-exportar').addEventListener('click', async () => {
    try {
      const r = await window.pc.exportarRelatorio(gerarRelatorio(d, av));
      if (r && r.ok) alert('Relatório salvo em:\n' + r.caminho);
      else if (r && r.erro) alert(r.erro);
    } catch (e) { alert('Não consegui exportar: ' + e.message); }
  });
  iniciarPainel(d);
  aplicarPersonalizacao();
  ligarPersonalizacao();
  if (ultimaMetrica) aplicarMetricas(ultimaMetrica, true);
  if (ultimaMetricaExtra) aplicarMetricasExtra(ultimaMetricaExtra);
  desenharGraficos();
  requestAnimationFrame(ajustarPainelNaTela);
}

function gerarRelatorio(d, av) {
  const ndTxt = (v) => (v === null || v === undefined || v === '') ? 'nao disponivel' : v;
  const L = [];
  const t = (s) => { L.push(''); L.push('=== ' + s + ' ==='); };
  L.push('ANALISADOR DE PC - RELATORIO (somente leitura)');
  L.push('Gerado em: ' + d.coletadoEm);
  L.push('Nota de saude: ' + av.nota + '/100');
  t('ANALISE DE PROBLEMAS (' + av.problemas.length + ')');
  if (!av.problemas.length) L.push('- Nenhum problema encontrado nas verificacoes automaticas.');
  av.problemas.forEach(p => {
    L.push('- [' + p.gravidade.toUpperCase() + '] ' + p.titulo);
    L.push('  ' + p.explicacao);
    L.push('  O que fazer: ' + p.sugestao);
  });
  t('SISTEMA');
  L.push('Windows: ' + ndTxt(d.sistema.windows) + ' versao ' + ndTxt(d.sistema.versaoWindows) + ' build ' + ndTxt(d.sistema.build));
  L.push('Computador: ' + ndTxt(d.sistema.fabricantePc) + ' ' + ndTxt(d.sistema.modeloPc));
  L.push('Placa-mae: ' + ndTxt(d.sistema.placaMaeFabricante) + ' ' + ndTxt(d.sistema.placaMaeModelo));
  L.push('BIOS: ' + ndTxt(d.sistema.biosFabricante) + ' ' + ndTxt(d.sistema.biosVersao) + ' (' + ndTxt(d.sistema.biosData) + ')');
  L.push('Ultimo boot: ' + ndTxt(d.sistema.ultimoBoot));
  L.push('Plano de energia: ' + ndTxt(d.sistema.planoEnergia));
  if (d.sistema.defender) {
    L.push('Defender ativo: ' + d.sistema.defender.ativo + ' | tempo real: ' + d.sistema.defender.tempoReal
      + ' | assinaturas: ' + ndTxt(d.sistema.defender.assinaturas));
  }
  t('PROCESSADOR');
  L.push(ndTxt(d.processador.nome) + ' (' + ndTxt(d.processador.fabricante) + ')');
  L.push('Nucleos/threads: ' + ndTxt(d.processador.nucleos) + '/' + ndTxt(d.processador.threads)
    + ' | clock max ' + ndTxt(d.processador.clockMaxMHz) + ' MHz | soquete ' + ndTxt(d.processador.soquete)
    + ' | temperatura ' + ndTxt(d.processador.temperaturaC));
  t('MEMORIA');
  L.push('Total: ' + ndTxt(d.memoria.totalGB) + ' GB | livre na coleta: ' + ndTxt(d.memoria.livreGB) + ' GB | slots: ' + ndTxt(d.memoria.slots));
  (d.memoria.modulos || []).forEach(m => L.push('- ' + ndTxt(m.slot) + ': ' + m.capacidadeGB + ' GB @ '
    + ndTxt(m.velocidadeConfiguradaMHz || m.velocidadeMHz) + ' MHz (' + ndTxt(m.fabricante) + ' ' + ndTxt(m.modeloPeca) + ')'));
  t('PLACA DE VIDEO');
  d.gpus.forEach(g => L.push('- ' + ndTxt(g.nome) + ' (' + ndTxt(g.fabricante) + ') | driver '
    + ndTxt(g.driver) + ' de ' + ndTxt(g.dataDriver) + ' | VRAM ' + ndTxt(g.vramGB) + ' GB'));
  t('ARMAZENAMENTO');
  d.armazenamento.discosFisicos.forEach(x => L.push('- ' + ndTxt(x.nome) + ' (' + ndTxt(x.tipo) + ', '
    + ndTxt(x.barramento) + ', ' + ndTxt(x.tamanhoGB) + ' GB, saude ' + ndTxt(x.saude)
    + ', firmware ' + ndTxt(x.firmware) + ')'));
  d.armazenamento.unidades.forEach(u => L.push('- ' + u.letra + ' livre ' + u.livreGB + ' GB de ' + u.totalGB + ' GB'));
  t('REDE');
  (d.rede || []).forEach(r => L.push('- ' + ndTxt(r.nome) + ': ' + ndTxt(r.descricao) + ' | '
    + ndTxt(r.estado) + ' | link ' + ndTxt(r.velocidadeLink) + ' | driver ' + ndTxt(r.driver)
    + ' de ' + ndTxt(r.dataDriver)));
  if ((d.dispositivosProblema || []).length) {
    t('DISPOSITIVOS COM PROBLEMA');
    d.dispositivosProblema.forEach(x => L.push('- ' + x.nome + ' (codigo ' + x.codigoErro + ')'));
  }
  t('INICIALIZACAO (' + d.inicializacao.length + ')');
  d.inicializacao.forEach(i => L.push('- ' + i.nome));
  t('PROCESSOS - MAIS MEMORIA');
  d.processos.topMemoria.forEach(p => L.push('- ' + p.nome + ': ' + p.memoriaMB + ' MB (' + p.instancias + ' instancia(s))'));
  t('PROCESSOS - MAIS CPU DESDE O BOOT');
  d.processos.topCpu.forEach(p => L.push('- ' + p.nome + ': ' + p.cpuSegundos + ' s'));
  t('SERVICOS AUTOMATICOS EM EXECUCAO (' + d.servicosAutomaticos.length + ')');
  d.servicosAutomaticos.forEach(s => L.push('- ' + s));
  t('PROGRAMAS INSTALADOS (' + d.programas.length + ')');
  d.programas.forEach(p => L.push('- ' + p.nome + (p.versao ? ' ' + p.versao : '')
    + (p.fabricante ? ' (' + p.fabricante + ')' : '')));
  L.push(''); L.push('FIM DO RELATORIO');
  return L.join('\r\n');
}

/* ===== Gráficos e métricas ao vivo ===== */
function desenharGrafico(id, historico, cor) {
  const c = document.getElementById(id);
  if (!c || !c.offsetParent) return;
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  if (!w || !h) return;
  c.width = w * dpr; c.height = h * dpr;
  const ctx = c.getContext('2d'); ctx.scale(dpr, dpr);
  ctx.strokeStyle = 'rgba(87,182,255,.18)'; ctx.lineWidth = 1;
  [0.25, 0.5, 0.75].forEach(f => { ctx.beginPath(); ctx.moveTo(0, h * f); ctx.lineTo(w, h * f); ctx.stroke(); });
  if (historico.length < 2) return;
  const passo = w / 59;
  ctx.beginPath();
  historico.forEach((v, i) => {
    const x = w - (historico.length - 1 - i) * passo;
    const y = h - (v / 100) * (h - 6) - 3;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = cor; ctx.lineWidth = 2; ctx.stroke();
  ctx.lineTo(w, h); ctx.lineTo(w - (historico.length - 1) * passo, h); ctx.closePath();
  ctx.fillStyle = cor + '33'; ctx.fill();
}
function desenharGraficos() {
  desenharGrafico('graf-cpu', historicoCpu,
    getComputedStyle(document.documentElement).getPropertyValue('--azul2').trim() || '#57b6ff');
  desenharGrafico('graf-ram', historicoRam, '#2fd67a');
}
function aplicarMetricas(m, reaplicando) {
  if (!m || !Number.isFinite(Number(m.cpu)) || !Number.isFinite(Number(m.ramPct))) return;
  ultimaMetrica = m;
  if (!reaplicando) {
    historicoCpu.push(m.cpu); if (historicoCpu.length > 60) historicoCpu.shift();
    historicoRam.push(m.ramPct); if (historicoRam.length > 60) historicoRam.shift();
    historicoMonitor.cpu.push(m.cpu); historicoMonitor.ram.push(m.ramPct);
    Object.values(historicoMonitor).forEach(h => { while (h.length > 120) h.shift(); });
    desenharMonitoramento();
  }
  const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  set('cpu-agora', m.cpu);
  set('ram-agora', `${m.ramUsadaGB} GB de ${m.ramTotalGB} GB (${m.ramPct}%)`);
  set('ram-pct', m.ramPct);
  set('ram-texto', `${m.ramUsadaGB} GB usados de ${m.ramTotalGB} GB`);
  const horas = Number(m.uptimeHoras) || 0;
  set('uptime', horas >= 48 ? (horas / 24).toFixed(1) + ' dias' : horas.toFixed(1) + ' h');
  atualizarBarra('ram-barra', m.ramPct);
  set('p-cpu', m.cpu); set('p-ram', m.ramPct);
  set('p-ram-texto', `${m.ramUsadaGB} GB de ${m.ramTotalGB} GB · Fonte da medição: ${m.fonteRam || '–'}`);
  set('p-cpu-fonte', `Fonte da medição: ${m.fonteCpu || '–'}`);
  set('nucleos-fonte', `Fonte da medição: ${m.fonteCpu || '–'}`);
  set('geral-fonte', `Fonte da medição: ${m.fonteCpu || '–'}`);
  set('diagnostico-coletor', m.coletorOk
    ? 'Coletor de métricas funcionando: total pela soma do tempo de CPU dos processos, a fórmula do Gerenciador de Tarefas.'
    : m.coletorDegradado
      ? `Coletor funcionando com fonte alternativa (não é o número do Gerenciador de Tarefas).${m.diagnosticoColetor ? ' Motivo registrado: ' + m.diagnosticoColetor + '.' : ''} Detalhes no arquivo diagnostico-metricas.log, na pasta de dados do programa.`
      : `Coletor de métricas indisponível — mostrando medição aproximada.${m.diagnosticoColetor ? ' Motivo registrado: ' + m.diagnosticoColetor + '.' : ''} Detalhes no arquivo diagnostico-metricas.log, na pasta de dados do programa.`);
  atualizarBarra('p-cpu-barra', m.cpu);
  atualizarBarra('p-ram-barra', m.ramPct);
  if (m.cpu >= 90 && m.coletorOk) { if (!cpuAltaDesde) cpuAltaDesde = Date.now(); }
  else cpuAltaDesde = null;
  atualizarAlertas();
  if (abaAtual === 'processador') {
    const nuc = document.getElementById('nucleos');
    if (nuc && Array.isArray(m.nucleos) && m.nucleos.length) {
      nuc.innerHTML = m.nucleos.map((v, i) =>
        `<div class="nucleo">Núcleo ${i + 1}<b>${v}%</b>${barra(v)}</div>`).join('');
    } else if (nuc) {
      // v2.0.7: sem fonte confiavel por nucleo, declarar em vez de
      // mostrar 100% falso de nucleo estacionado.
      nuc.innerHTML = `<div class="nucleo">Total agora<b>${m.cpu}%</b>${barra(m.cpu)}</div>`
        + '<div class="detalhe" style="grid-column:1/-1">Uso por núcleo indisponível: o Windows não expõe uma leitura por núcleo confiável neste PC (núcleo dormindo marcava 100% falso). O total acima é pela soma do tempo de CPU dos processos, a fórmula do Gerenciador de Tarefas.</div>';
    }
  }
  if (abaAtual === 'geral') desenharGraficos();
}
function aplicarMetricasExtra(m) {
  if (!m) return;
  ultimaMetricaExtra = m;
  const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  set('p-gpu', m.gpuPct == null ? '–' : m.gpuPct);
  if (m.gpuPct == null) {
    const gb = document.getElementById('p-gpu-barra');
    if (gb) gb.innerHTML = '';
  } else atualizarBarra('p-gpu-barra', m.gpuPct);
  set('p-down', m.downloadMbps == null ? '–' : m.downloadMbps + ' Mbps');
  set('p-up', m.uploadMbps == null ? '–' : m.uploadMbps + ' Mbps');
  set('p-temp', m.temperaturaCpuC == null ? 'não disponível' : m.temperaturaCpuC + ' °C');
  if (m.gpuPct != null) historicoMonitor.gpu.push(m.gpuPct);
  if (m.downloadMbps != null) historicoMonitor.redeDown.push(m.downloadMbps);
  if (m.uploadMbps != null) historicoMonitor.redeUp.push(m.uploadMbps);
  if (m.temperaturaCpuC != null) historicoMonitor.tempCpu.push(m.temperaturaCpuC);
  Object.values(historicoMonitor).forEach(h => { while (h.length > 120) h.shift(); });
  desenharMonitoramento();
  if ('midia' in m) mostrarMidia(m.midia);
}
window.pc.aoReceberMetricas(aplicarMetricas);
window.pc.aoReceberMetricasExtra(aplicarMetricasExtra);

async function carregar() {
  $('#conteudo').innerHTML = '<div class="carregando">Coletando informações do computador…</div>';
  document.body.classList.remove('painel-ativo');
  try {
    const d = await window.pc.coletar();
    if (!d || d.erro) throw new Error((d && d.erro) || 'A coleta não retornou dados.');
    dados = d;
    renderizar(d);
    carregarAvancado();
  } catch (e) {
    $('#conteudo').innerHTML = `<div class="carregando">${esc(e.message)}<br><br><button class="botao" id="btn-tentar-de-novo">Tentar de novo</button></div>`;
    document.getElementById('btn-tentar-de-novo').addEventListener('click', carregar);
  }
}
aplicarTema();
carregar();

/* ===== v3: hardware avançado, sensores, monitoramento, rede,
   diagnóstico inteligente e relatórios ===== */
function rotuloChave(k) {
  return String(k).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ')
    .replace(/^./, c => c.toUpperCase());
}
function valorTexto(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'boolean') return v ? 'Sim' : 'Não';
  if (Array.isArray(v)) {
    // Lista de objetos vira pares legíveis (paresDeObjeto), nunca JSON cru.
    if (!v.length || v.some(x => x && typeof x === 'object')) return null;
    return v.map(x => String(x)).join('; ');
  }
  if (typeof v === 'object') return null;
  return String(v);
}
function paresDeObjeto(obj, prefixo = '', nivel = 0) {
  const pares = [];
  if (!obj || typeof obj !== 'object' || nivel > 2) return pares;
  for (const [k, v] of Object.entries(obj)) {
    if (['disponivel', 'erro', 'ok'].includes(k)) continue;
    const rotulo = prefixo ? prefixo + ' · ' + rotuloChave(k) : rotuloChave(k);
    const texto = valorTexto(v);
    if (texto !== null) pares.push([rotulo, esc(texto)]);
    else if (v && typeof v === 'object' && !Array.isArray(v)) {
      pares.push(...paresDeObjeto(v, rotulo, nivel + 1));
    } else if (Array.isArray(v)) {
      v.slice(0, 30).forEach((item, i) => {
        const t = valorTexto(item);
        if (t !== null) pares.push([rotulo + ' ' + (i + 1), esc(t)]);
        else pares.push(...paresDeObjeto(item, rotulo + ' ' + (i + 1), nivel + 1));
      });
    }
  }
  return pares.slice(0, 160);
}
function cartaoAvancado(titulo, dadosSecao) {
  if (!dadosSecao) return `<div class="cartao componente"><h3>${esc(titulo)}</h3><div class="vazio">${avancadoErro ? 'Não disponível nesta coleta.' : 'Coletando…'}</div></div>`;
  if (dadosSecao.disponivel === false || dadosSecao.ok === false) {
    return `<div class="cartao componente"><h3>${esc(titulo)}</h3><div class="vazio">Não disponível nesta coleta${dadosSecao.erro ? ': ' + esc(dadosSecao.erro) : ''}. Nenhum valor foi inventado.</div></div>`;
  }
  const pares = paresDeObjeto(dadosSecao);
  return `<div class="cartao componente"><h3>${esc(titulo)}</h3>${pares.length ? spec(pares) : '<div class="vazio">Sem dados retornados por esta fonte.</div>'}</div>`;
}
function cartaoTesteRede(resultado) {
  if (!resultado) return '';
  if (resultado.disponivel === false || resultado.erro) {
    return `<div class="cartao componente"><h3>Teste de conectividade</h3><div class="vazio">Não foi possível testar${resultado.erro ? ': ' + esc(resultado.erro) : ''}.</div></div>`;
  }
  const alvos = Array.isArray(resultado.alvos) ? resultado.alvos : [];
  const pares = [];
  if (resultado.testadoEm) pares.push(['Testado em', esc(resultado.testadoEm)]);
  for (const a of alvos) {
    const estado = a.ok ? '✅ Respondendo' : '❌ Sem resposta';
    const latencia = a.latenciaMs == null ? '–' : String(a.latenciaMs).replace('.', ',') + ' ms';
    const perda = a.perdaPct == null ? '–' : a.perdaPct + '%';
    pares.push([esc(a.nome || 'Alvo'),
      `${estado} · alvo ${esc(a.alvo || 'não identificado')} · latência ${latencia} · perda ${perda}` +
      (a.erro ? ' · ' + esc(a.erro) : '')]);
  }
  return `<div class="cartao componente"><h3>Teste de conectividade</h3>${pares.length ? spec(pares) : '<div class="vazio">Sem alvos retornados.</div>'}</div>`;
}
function secoesAvancadas() {
  if (!avancado) return {};
  if (avancado.secoes) return avancado.secoes;
  return { cpu: avancado.processador, gpu: avancado.gpus,
    memoria: avancado.memoria, armazenamento: avancado.discos,
    placaMae: avancado.placaMaeEBios, bateria: avancado.bateria,
    windows: avancado.windows, rede: avancado.rede,
    sensores: avancado.sensores, refrigeracao: avancado.sensores };
}
function sensoresLista() {
  const sec = secoesAvancadas();
  const sensores = sec.sensores || {};
  const dados = sensores.dados || sensores;
  const monitor = dados.monitorHardware?.dados || dados.monitorHardware || {};
  const lista = monitor.sensores || dados.lista || dados.sensores || dados.itens || [];
  const unidades = { Temperature:'°C', Fan:'RPM', Voltage:'V', Power:'W', Load:'%', Clock:'MHz', Data:'GB', SmallData:'MB', Flow:'L/h', Control:'%', Level:'%' };
  return (Array.isArray(lista) ? lista : []).map(s => ({ ...s,
    unidade: s.unidade || unidades[s.tipo] || '', fonte: monitor.fonte || 'monitor de hardware' }));
}
function secoesV3(d, av) {
  const sec = secoesAvancadas();
  const admin = avancado ? (avancado.admin === true || avancado.administrador?.dados?.administrador === true || avancado.administrador?.administrador === true || avancado.administrador?.ehAdministrador === true || sec.admin === true) : null;
  const avisoAdmin = admin === false
    ? `<div class="alerta" style="display:block">Você está sem privilégio de administrador. Sensores, SMART e alguns eventos podem ficar indisponíveis. <button class="botao secundario" id="btn-admin" style="margin-left:8px">Reabrir como administrador</button></div>`
    : admin === true ? '<div class="detalhe" style="margin-bottom:12px">✅ Executando como administrador: coleta completa liberada.</div>' : '';
  const erro = avancadoErro ? `<div class="alerta" style="display:block">Coleta avançada: ${esc(avancadoErro)}</div>` : '';
  const hardware = `<section class="secao${abaAtual === 'hardware' ? ' ativa' : ''}" id="aba-hardware">
    <h1>Hardware</h1><div class="descricao">Coleta técnica detalhada, somente leitura. Sensor ou dado ausente aparece como não disponível — nunca como número inventado.</div>
    ${avisoAdmin}${erro}
    ${cartaoAvancado('Processador detalhado', sec.cpu || sec.processador)}
    ${cartaoAvancado('Placa de vídeo detalhada', sec.gpu || sec.video)}
    ${cartaoAvancado('Memória detalhada', sec.memoria || sec.ram)}
    ${cartaoAvancado('Armazenamento e SMART', sec.armazenamento || sec.discos)}
    ${cartaoAvancado('Placa-mãe e BIOS/UEFI', sec.placaMae || sec.motherboard)}
    ${cartaoAvancado('Refrigeração e ventoinhas', sec.refrigeracao || sec.cooling)}
    ${cartaoAvancado('Bateria', sec.bateria)}
  </section>`;
  const sensores = sensoresLista();
  const temperaturas = `<section class="secao${abaAtual === 'temperaturas' ? ' ativa' : ''}" id="aba-temperaturas">
    <h1>Temperaturas e sensores</h1><div class="descricao">Leituras reais de sensores quando o hardware e as fontes permitem (LibreHardwareMonitor/OpenHardwareMonitor em execução, nvidia-smi, SMART e zona térmica declarada como zona).</div>
    ${avisoAdmin}${erro}
    ${sensores.length ? `<div class="grade">${sensores.map(s => `<div class="cartao"><h3>${esc(s.tipo || s.categoria || 'Sensor')}</h3><div class="sensor">${esc(s.valor ?? s.value ?? '–')} <small>${esc(s.unidade || s.unit || '')}</small></div>${detalhe(esc(s.nome || s.name || '') + (s.hardware ? ' · ' + esc(s.hardware) : '') + (s.fonte ? '<br>Fonte: ' + esc(s.fonte) : ''))}</div>`).join('')}</div>`
      : '<div class="cartao"><div class="vazio">Nenhum sensor de temperatura foi exposto nesta coleta. Para CPU/GPU reais, abra o LibreHardwareMonitor como administrador e atualize a coleta, ou reabra este programa como administrador. A zona térmica ACPI, quando existe, não é a temperatura do processador.</div></div>'}
    ${cartaoAvancado('Sensores (detalhe da coleta)', sec.sensores)}
  </section>`;
  const monitoramento = `<section class="secao${abaAtual === 'monitoramento' ? ' ativa' : ''}" id="aba-monitoramento">
    <h1>Monitoramento</h1><div class="descricao">Histórico recente enquanto o programa está aberto (últimas amostras). CPU pela soma dos processos e RAM sem cache modificado, como aprovado.</div>
    <div class="grade-2">
      ${[['CPU (%)','mon-cpu'],['RAM (%)','mon-ram'],['GPU (%)','mon-gpu'],['Rede — download (Mbps)','mon-down'],['Rede — upload (Mbps)','mon-up'],['Temperatura CPU/zona (°C)','mon-temp']]
        .map(([t,id]) => `<div class="cartao"><h3>${t}</h3><canvas class="grafico" id="${id}"></canvas><div class="detalhe" id="${id}-atual">–</div></div>`).join('')}
    </div>
  </section>`;
  const rede = `<section class="secao${abaAtual === 'rede' ? ' ativa' : ''}" id="aba-rede">
    <h1>Rede</h1><div class="descricao">Adaptadores, endereços, gateway, DNS, DHCP e Wi-Fi. IP/MAC aparecem só neste computador e no relatório que você gerar.</div>
    <div class="acoes"><button class="botao" id="btn-teste-rede">Testar conectividade e latência</button></div>
    <div id="resultado-rede">${testeRede ? cartaoTesteRede(testeRede) : ''}</div>
    ${cartaoAvancado('Rede detalhada', sec.rede)}
  </section>`;
  const relatorios = `<section class="secao${abaAtual === 'relatorios' ? ' ativa' : ''}" id="aba-relatorios">
    <h1>Relatórios</h1><div class="descricao">Relatório técnico completo com hardware, Windows, temperaturas, discos, memória, rede, problemas e recomendações. Você escolhe onde salvar; nada é enviado.</div>
    <div class="acoes">
      <button class="botao" data-relatorio="pdf">Exportar PDF</button>
      <button class="botao secundario" data-relatorio="html">Exportar HTML</button>
      <button class="botao secundario" data-relatorio="txt">Exportar TXT</button>
      <button class="botao secundario" data-relatorio="json">Exportar JSON</button>
    </div>
    <div class="detalhe" id="relatorio-status"></div>
    ${cartaoAvancado('Windows detalhado', sec.windows || sec.sistema)}
  </section>`;
  return hardware + temperaturas + monitoramento + rede + relatorios;
}
function desenharGraficoGenerico(id, historico, cor, maximo) {
  const c = document.getElementById(id);
  if (!c || !c.offsetParent || historico.length < 2) return;
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  if (!w || !h) return;
  c.width = w * dpr; c.height = h * dpr;
  const ctx = c.getContext('2d'); ctx.scale(dpr, dpr);
  const max = maximo || Math.max(10, ...historico) * 1.15;
  ctx.strokeStyle = 'rgba(87,182,255,.18)';
  [0.25,0.5,0.75].forEach(f => { ctx.beginPath(); ctx.moveTo(0,h*f); ctx.lineTo(w,h*f); ctx.stroke(); });
  ctx.beginPath();
  historico.forEach((v,i) => {
    const x = w - (historico.length - 1 - i) * (w / 119);
    const y = h - (Math.min(v,max)/max)*(h-6)-3;
    if (i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
  });
  ctx.strokeStyle = cor; ctx.lineWidth = 2; ctx.stroke();
  const atual = document.getElementById(id + '-atual');
  if (atual) atual.textContent = 'Atual: ' + historico[historico.length-1];
}
function desenharMonitoramento() {
  if (abaAtual !== 'monitoramento') return;
  desenharGraficoGenerico('mon-cpu', historicoMonitor.cpu, '#57b6ff', 100);
  desenharGraficoGenerico('mon-ram', historicoMonitor.ram, '#2fd67a', 100);
  desenharGraficoGenerico('mon-gpu', historicoMonitor.gpu, '#c084fc', 100);
  desenharGraficoGenerico('mon-down', historicoMonitor.redeDown, '#ffc233');
  desenharGraficoGenerico('mon-up', historicoMonitor.redeUp, '#ff9a3d');
  desenharGraficoGenerico('mon-temp', historicoMonitor.tempCpu, '#ff5470', 110);
}
async function carregarAvancado() {
  try {
    const r = await window.pc.coletarAvancado();
    if (r && r.ok) { avancado = r.dados; avancadoErro = null; }
    else { avancadoErro = (r && r.erro) || 'indisponível'; }
  } catch (e) { avancadoErro = e.message; }
  if (dados) renderizar(dados);
}
function montarColetaRelatorio(d, av) {
  const sec = secoesAvancadas();
  const dadosSecao = (x) => (x && x.dados) || x || null;
  return { ...d, coletadoEm: new Date().toISOString(), basico: d, avancado,
    hardware: { cpu: dadosSecao(sec.cpu), gpu: dadosSecao(sec.gpu),
      memoria: dadosSecao(sec.memoria), discos: dadosSecao(sec.armazenamento),
      placaMae: dadosSecao(sec.placaMae), bateria: dadosSecao(sec.bateria) },
    windows: dadosSecao(sec.windows), redeAvancada: dadosSecao(sec.rede),
    sensores: dadosSecao(sec.sensores),
    metricas: { ...(ultimaMetrica || {}), ...(ultimaMetricaExtra || {}),
      cpuPct: ultimaMetrica?.cpu, ramPct: ultimaMetrica?.ramPct,
      temperaturaCpuC: ultimaMetricaExtra?.temperaturaCpuC },
    problemas: av ? av.problemas : [] };
}
function ligarSecoesV3(d, av) {
  const btnAdmin = document.getElementById('btn-admin');
  if (btnAdmin) btnAdmin.addEventListener('click', async () => {
    if (!confirm('Reabrir o Analisador como administrador? O Windows vai pedir confirmação. Nada será alterado no computador.')) return;
    const r = await window.pc.reabrirAdmin();
    if (r && !r.ok) alert(r.erro || 'Não consegui reabrir como administrador.');
  });
  const btnRede = document.getElementById('btn-teste-rede');
  if (btnRede) btnRede.addEventListener('click', async () => {
    btnRede.disabled = true; btnRede.textContent = 'Testando…';
    try {
      const r = await window.pc.testarRede();
      testeRede = r && r.ok ? r.dados : { disponivel: false, erro: (r && r.erro) || 'falhou' };
    } catch (e) { testeRede = { disponivel: false, erro: e.message }; }
    renderizar(d);
  });
  document.querySelectorAll('[data-relatorio]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const formato = btn.dataset.relatorio;
      const status = document.getElementById('relatorio-status');
      try {
        const coleta = montarColetaRelatorio(d, av);
        const diag = window.DiagnosticoInteligente;
        let conteudo;
        if (diag && diag.gerarRelatorio) {
          conteudo = diag.gerarRelatorio(coleta, formato === 'pdf' ? 'html' : formato);
          if (conteudo && typeof conteudo === 'object') {
            conteudo = conteudo[formato === 'pdf' ? 'html' : formato] || JSON.stringify(conteudo, null, 2);
          }
        } else if (formato === 'json') conteudo = JSON.stringify(coleta, null, 2);
        else if (formato === 'html' || formato === 'pdf') {
          conteudo = '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Relatório técnico</title><body><pre>'
            + esc(gerarRelatorio(d, av)) + '</pre></body></html>';
        } else conteudo = gerarRelatorio(d, av);
        const r = await window.pc.exportarRelatorioFormato(formato, String(conteudo));
        if (status) status.textContent = r && r.ok ? 'Relatório salvo em: ' + r.caminho
          : (r && r.erro) || 'Exportação cancelada.';
      } catch (e) { if (status) status.textContent = 'Não consegui exportar: ' + e.message; }
    });
  });
}
function diagnosticosInteligentesHtml(d, av) {
  const diag = window.DiagnosticoInteligente;
  if (!diag) return '';
  try {
    const coleta = montarColetaRelatorio(d, av);
    const resultado = diag.diagnosticar ? diag.diagnosticar(coleta)
      : diag.analisar ? diag.analisar(coleta) : null;
    const lista = Array.isArray(resultado) ? resultado
      : (resultado && (resultado.diagnosticos || resultado.problemas)) || [];
    if (!lista.length) return '<div class="detalhe" style="margin-top:14px">Diagnóstico inteligente avançado: nenhum problema adicional com evidência suficiente nesta coleta.</div>';
    const rotulo = { critico:'Crítico', alto:'Alto', medio:'Médio', baixo:'Baixo', informativo:'Informativo', atencao:'Atenção', info:'Informação' };
    return '<h2 style="font-size:18px;margin:22px 0 12px">Diagnóstico inteligente avançado</h2>' + lista.map(p => `
      <div class="problema ${p.gravidade === 'critico' || p.gravidade === 'alto' ? 'critico' : p.gravidade === 'medio' || p.gravidade === 'atencao' ? 'atencao' : 'info'}">
        <div class="icone">⚕</div><div>
          <h4>${esc(p.nome || p.titulo || 'Diagnóstico')} <span class="selo azul">${esc(rotulo[p.gravidade] || p.gravidade || '')}</span></h4>
          ${p.componente ? `<p><b>Componente:</b> ${esc(p.componente)}</p>` : ''}
          ${(p.evidencias || []).length ? `<p><b>Evidências:</b> ${esc(p.evidencias.join('; '))}</p>` : ''}
          ${p.causaProvavel ? `<p><b>Causa provável:</b> ${esc(p.causaProvavel)}</p>` : ''}
          ${p.recomendacao || p.sugestao ? `<p><b>Recomendação:</b> ${esc(p.recomendacao || p.sugestao)}</p>` : ''}
          ${p.confianca ? `<p><b>Confiança:</b> ${esc(p.confianca)}</p>` : ''}
        </div>
      </div>`).join('');
  } catch { return ''; }
}
