# Analisador de PC

Programa para Windows, com interface escura (preto e azul), focado na **saúde do computador**. Ele mostra o desempenho ao vivo, detalha cada peça da máquina e aponta problemas — **somente leitura**: nada é alterado, corrigido ou desinstalado sozinho.

![Painel para a segunda tela](docs/prints/painel.png)

> As imagens deste README são ilustrativas, feitas em ambiente de teste com dados simulados. No seu computador, aparecem as peças, marcas e drivers reais da sua máquina.

## O que tem

### Painel para a segunda tela

Desenho fixo e bonito, que se adapta sozinho à tela: cresce em tela grande ou cheia, encolhe em janela pequena, sempre sem barra de rolagem.

- **Relógio e data** grandes, com segundos.
- **Previsão do tempo com ícones** (sol, nuvem, chuva, tempestade…): temperatura agora, mínima/máxima, chance de chuva, umidade e os próximos 3 dias. A cidade padrão é **Arapongas/PR** e pode ser trocada em **Personalizar**.
- **Mídia**: o que está tocando agora no Windows (título, artista e aplicativo) e só três botões — **voltar, play/pausa e avançar**.
- **Desempenho do computador** ao vivo: processador (com temperatura se houver leitura real), memória RAM, placa de vídeo, rede e discos, padronizados em linhas.
- Alertas discretos (disco quase cheio, processador muito ocupado por muito tempo), botão **Sempre acima** (para a janelinha flutuar sobre outros programas) e **Tela cheia**.

### Visão geral completa

Nota de saúde do PC, uso ao vivo e **cada peça individualmente, com todas as informações coletadas**:

- Processador: marca, núcleos/threads, clock, cache, soquete, arquitetura, virtualização e temperatura se houver leitura.
- Placa-mãe e computador: marcas, modelos, versões e BIOS/UEFI.
- Cada pente de memória: slot, marca, modelo da peça, capacidade, tipo (DDR3/4/5), velocidade e tensão.
- Placa de vídeo: marca, processador de vídeo, memória de vídeo, driver e data do driver, resolução.
- Cada disco físico: marca, modelo, tipo (SSD/HDD), barramento, capacidade, saúde, firmware; e os volumes com espaço livre/total.
- Rede, áudio, monitores e bateria, quando existirem.
- Windows (versão e build), Defender, última atualização e plano de energia.
- Botão para **exportar um relatório em `.txt`**.

![Visão geral, peça por peça](docs/prints/visao-geral.png)

### Análise de problemas

Ferramenta que verifica o computador e mostra os problemas encontrados, com **gravidade** (crítico, atenção ou informação), explicação em português simples e sugestão do que fazer. Ela verifica, entre outras coisas:

- espaço livre e saúde dos discos, e se há SSD;
- memória: quantidade, ocupação, pentes com velocidades diferentes e slots livres;
- programas que abrem junto com o Windows;
- Defender ligado, assinaturas e última verificação;
- idade da última atualização do Windows e drivers antigos;
- dispositivos com erro, temperatura alta, plano de energia de economia;
- processo consumindo muita memória, tempo sem reiniciar e bateria baixa.

Se estiver tudo bem, ela diz que está tudo bem. **Nenhuma correção é aplicada automaticamente** — quem decide é você.

![Análise de problemas](docs/prints/analise-de-problemas.png)

### Menus de detalhe e Personalizar

- **Processador** (uso por núcleo ao vivo), **Memória**, **Placa de vídeo**, **Armazenamento**, **Sistema**, **Inicialização**, **Processos**, **Serviços** e **Programas** instalados.
- **Personalizar**: cidade do tempo, cor de destaque, fundo do tema escuro, tamanho da fonte do painel, imagem de fundo com escurecimento, transparência da janela (30% a 100%), sempre acima das outras janelas e iniciar com o Windows. Tudo fica salvo só neste computador.

## Como baixar e usar (executável pronto)

1. Na página do projeto no GitHub, abra **Releases** e baixe o arquivo `analisador-de-pc-windows.zip` da versão mais recente.
2. Extraia o zip em qualquer pasta.
3. Abra `AnalisadorDePC.exe` com dois cliques. Não precisa instalar nada.
4. Para a segunda tela: arraste a janela para o outro monitor e clique em **Tela cheia** no Painel. O programa lembra posição, tamanho e tela cheia na próxima abertura.
5. Para ganhar espaço, oculte a barra de menus no botão **◀** (ou **Ctrl+B**); o botão **☰** traz a barra de volta.
6. Fechar a janela esconde o programa na bandeja do sistema. Para sair de vez, clique com o botão direito no ícone da bandeja e escolha **Sair**.

> **Aviso do Windows na primeira abertura:** o executável não tem assinatura digital, então o Windows SmartScreen pode mostrar um aviso de "editor desconhecido". É o comportamento padrão do Windows com programas sem assinatura. Se você baixou da Release oficial deste projeto, clique em **Mais informações** e depois em **Executar assim mesmo**.

## Requisitos

- Windows 10 ou 11, 64 bits.
- Internet apenas para a previsão do tempo (Open-Meteo). O resto funciona sem internet.

## Rodar do código-fonte e gerar o executável

Você precisa do [Node.js](https://nodejs.org) instalado.

```bash
# instalar as dependências de desenvolvimento (Electron e empacotador)
npm install

# rodar o programa direto do código-fonte
npm start

# gerar o executável para Windows (pasta dist/AnalisadorDePC-win32-x64)
npm run dist
```

O programa é feito com Electron. A coleta de dados do Windows é feita por scripts PowerShell somente leitura, na pasta `scripts/`.

## Privacidade e segurança

- **Somente leitura**: não altera configuração, não desinstala nada, não para serviços e não corrige problemas sozinho. As únicas ações são as que você dispara (botões de mídia, tela cheia, exportar relatório, iniciar com o Windows se você ligar a opção).
- **Não coleta** documentos, senhas, histórico de navegação, IP, MAC, nome de usuário nem número de série das peças. O modelo da peça de memória que aparece é o código do produto, não número de série.
- Nada é enviado para servidor nenhum. A única conexão de rede é a previsão do tempo, no [Open-Meteo](https://open-meteo.com), sem chave e sem conta: só as coordenadas da cidade escolhida são enviadas para buscar a previsão.
- As preferências (cidade, cor, transparência etc.) ficam salvas só no seu computador.

## Limites honestos

- **Temperatura** só aparece se o Windows expuser a leitura neste PC; em muitos computadores ela não está disponível, e aí o programa mostra "não disponível" em vez de inventar um número.
- O uso da placa de vídeo e a velocidade de rede vêm dos contadores do Windows e podem não existir em algumas máquinas.
- O executável **não é assinado digitalmente** (veja o aviso do SmartScreen acima).
- A nota de saúde e a análise de problemas são um diagnóstico de orientação, não um laudo: elas se baseiam nos dados que o Windows entrega.

## Licença

MIT — veja o arquivo [LICENSE](LICENSE).
