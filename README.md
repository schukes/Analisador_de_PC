# Analisador de PC

Programa Windows com interface gráfica escura (preto e azul), focado na **saúde do computador**. Somente leitura: nada é alterado, corrigido ou desinstalado sozinho.

## O que tem

1. **Painel em tempo real** — desenho fixo e bonito, sem editar tamanho de cartão. Ele se adapta sozinho à tela: cresce em tela grande/cheia, encolhe em janela pequena, sempre sem barra de rolagem.
   - **Relógio e data** grandes.
   - **Previsão do tempo com ícones** (sol, nuvem, chuva, tempestade…): temperatura agora, mínima/máxima, chance de chuva, umidade e os próximos 3 dias. Cidade padrão **Arapongas/PR**, alterável em **Personalizar**.
   - **Mídia**: o que está tocando agora (título, artista e aplicativo) e só três botões — **voltar, play/pausa e avançar**.
   - **Desempenho do computador** ao vivo: processador (com temperatura se houver leitura real), memória RAM, placa de vídeo, rede e discos, padronizados em linhas.
   - Alertas discretos (disco quase cheio, CPU alta sustentada), botão **Sempre acima** e **Tela cheia**.
2. **Visão geral completa** — nota de saúde, uso ao vivo e **cada peça individualmente com todas as informações coletadas**: processador, placa-mãe/computador, cada pente de memória (marca, modelo da peça, slot, velocidade, tensão), placa de vídeo (marca, VRAM, driver e data), cada disco físico (marca, modelo, tipo, saúde, firmware), adaptadores de rede (marca/modelo, link, driver), áudio, monitores e bateria. Exporta relatório em `.txt`.
3. **Análise de problemas** — ferramenta que verifica o computador e mostra os problemas com gravidade (crítico, atenção, informação), explicação em português simples e sugestão do que fazer. Verifica espaço e saúde dos discos, SSD presente, memória (quantidade, ocupação, pentes e slots), programas na inicialização, Defender ligado e atualizado, idade da última atualização do Windows, drivers antigos, dispositivos com erro, temperatura, plano de energia, processo consumindo muita memória, tempo sem reiniciar e bateria baixa. Se estiver tudo bem, ela diz que está tudo bem. **Nenhuma correção é aplicada automaticamente.**
4. **Menus de detalhe** — Processador (uso por núcleo ao vivo), Memória, Placa de vídeo, Armazenamento, Sistema, Inicialização, Processos, Serviços e Programas instalados.
5. **Personalizar** — cidade do tempo, cor de destaque, fundo do tema escuro, tamanho da fonte do painel, imagem de fundo com escurecimento, transparência da janela (30%–100%), sempre acima das outras janelas e iniciar com o Windows. Tudo salvo neste computador.

## Como usar

1. Extraia o zip em qualquer pasta.
2. Abra `AnalisadorDePC.exe` com dois cliques. Não precisa instalar nada.
3. Use em qualquer tela: deixe a janela do tamanho que quiser ou clique em **Tela cheia** no Painel. O programa lembra posição, tamanho e tela cheia na próxima abertura.
4. Para ganhar espaço, oculte a barra de menus no botão **◀** (ou **Ctrl+B**); o botão **☰** traz a barra de volta. A escolha fica salva.
5. Fechar a janela esconde o programa na bandeja do sistema. Para sair de vez, clique com o botão direito no ícone da bandeja e escolha **Sair**.

## Privacidade e segurança

- **Somente leitura**: não altera configuração, não desinstala nada, não para serviços e não corrige problemas sozinho. As únicas ações são as que você dispara (botões de mídia, tela cheia, exportar relatório).
- Não coleta documentos, senhas, histórico, IP, MAC, nome de usuário ou número de série. Modelo da peça de memória é o código do produto, não número de série.
- Temperatura só é mostrada se a leitura real do Windows funcionar; caso contrário, aparece "não disponível" em vez de um número inventado.
- A previsão do tempo vem do Open-Meteo (open-meteo.com), sem chave e sem conta; só as coordenadas da cidade escolhida são enviadas para buscar a previsão. O Simepar foi avaliado como fonte (previsão por município do Paraná), mas não oferece API pública de dados — só a página web, protegida por verificação de segurança e sem condição/mínima/máxima em texto acessível —, então a fonte declarada na tela continua sendo o Open-Meteo, para qualquer cidade.

## Observações

- Versão 2.0.3 (2026-12-31): textos reformulados — o programa se apresenta como análise/saúde do computador para usar em qualquer tela. Funcionamento e métricas iguais aos da 2.0.2, aprovada em teste no PC real.
- Versão 2.0.2 (2026-12-31): o uso do processador no Windows agora vem do contador de desempenho do próprio Windows (PercentProcessorUtility, o mesmo número do Gerenciador de Tarefas, já normalizado por frequência e estacionamento de núcleos), lido por um coletor contínuo leve com mediana de 3 amostras. A medição anterior pelos tempos brutos do sistema distorcia em núcleo estacionado/turbo: em uso leve real de ~28% mostrava 89% com vários núcleos em 100% ao fechar o Gerenciador de Tarefas. RAM: disponível pelo contador do Windows (o mesmo do Gerenciador de Tarefas; a fonte anterior contava ~2 GB a mais). As demais correções da 2.0.1 (GPU, rede, discos, temperatura) foram mantidas.
- Versão 2.0.1 (2026-12-31): auditoria e correção de todas as métricas ao vivo. Processador: núcleos estacionados/dormindo podiam cravar em 100% em uso leve porque o cálculo dividia pelo avanço dos contadores do sistema; agora divide pelo tempo real decorrido numa janela de ~3 segundos, batendo com o Gerenciador de Tarefas e sem o pico da própria coleta inflar o resultado. RAM: mediana de 5 amostras (memória disponível, cache não conta como uso, igual ao Gerenciador). Placa de vídeo: método do Gerenciador (soma por motor de cada placa, vale o motor mais usado, duas amostras) em vez de somar o motor 3D de todas as placas. Rede: só adaptadores físicos ativos, sem contar adaptador virtual duas vezes. Temperatura: mediana de 3 leituras. Discos: percentual e alerta pelos bytes exatos. A coleta extra (GPU/rede/mídia) passou de 5 para 10 segundos.
- Versão 2.0.0 (2026-12-30): reformulação como programa de saúde do computador. Saíram o histórico de copiar e colar (e o monitoramento da área de transferência), o bloco de notas, os atalhos rápidos e o timer; o Painel virou um desenho fixo (relógio/data, tempo com ícones de Arapongas/PR alterável nas configurações, mídia só com voltar/play-pause/avançar e desempenho), sem o vai-e-vem de tamanho de cartão. A Visão geral agora coleta e mostra cada peça individualmente (marcas, modelos, drivers e datas, saúde e temperatura se houver) e entrou a **Análise de problemas**. Preferências de aparência/janela das versões anteriores são aproveitadas.
- Versões anteriores: 1.6.0 painel alinhado em grade; 1.5.0 cartão Desempenho único, tocando agora, transparência e sempre acima; 1.4.0 saíram player embutido e metrônomo/afinador; 1.3.x personalização e correções do teste no PC real; 1.2.0 auditoria de segurança.
- O uso de GPU e a velocidade de rede são lidos dos contadores do Windows a cada poucos segundos. O executável não é assinado, então o Windows SmartScreen pode avisar na primeira abertura.
