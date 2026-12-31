'use strict';
const { contextBridge, ipcRenderer } = require('electron');

/* Ponte mínima (v2.0.0): coleta, relatório, mídia (voltar/play/
   avançar), janela e métricas. Sem clipboard nem atalhos. */
contextBridge.exposeInMainWorld('pc', {
  coletar: () => ipcRenderer.invoke('coletar'),
  coletarAvancado: () => ipcRenderer.invoke('coletar-avancado'),
  testarRede: () => ipcRenderer.invoke('testar-rede'),
  exportarRelatorioFormato: (formato, conteudo) => ipcRenderer.invoke('exportar-relatorio-formato', formato, conteudo),
  reabrirAdmin: () => ipcRenderer.invoke('reabrir-admin'),
  copiarDiagnostico: () => ipcRenderer.invoke('copiar-diagnostico'),
  exportarRelatorio: (texto) => ipcRenderer.invoke('exportar-relatorio', texto),
  aoReceberMetricas: (cb) => ipcRenderer.on('metricas', (_e, m) => cb(m)),
  aoReceberMetricasExtra: (cb) => ipcRenderer.on('metricas-extra', (_e, m) => cb(m)),
  acao: (acao) => ipcRenderer.invoke('acao', acao),
  telaCheia: () => ipcRenderer.invoke('tela-cheia'),
  janelaAparencia: (opcoes) => ipcRenderer.invoke('janela-aparencia', opcoes),
  iniciarComWindows: (ligar) => ipcRenderer.invoke('iniciar-com-windows', ligar),
});
