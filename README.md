<p align="center">
  <img src="extension/icons/icon128.png" alt="InstaRadar" width="84" />
</p>

# InstaRadar

Extensão gratuita e em Português (PT-BR) para **Google Chrome** e **Microsoft Edge** que ajuda você a gerenciar seguidores do Instagram de forma prática, rápida e segura — rodando 100% no seu navegador, sem pedir senha e sem servidores externos.

## Principais recursos

- **Quem não segue de volta:** lista clara com busca instantânea, filtros rápidos (`Só sem foto`, `Só privados`, `Só verificados`) e ordenação (`A → Z`, `Z → A`, `Sem foto primeiro`, etc.).
- **Deixaram de seguir & Novos seguidores:** compara automaticamente cada escaneamento com o anterior para mostrar exatamente quem saiu e quem começou a te seguir.
- **Aba de Fãs:** veja quem segue você, mas você ainda não segue de volta.
- **Lista de Proteção (Whitelist):** proteja amigos, familiares e contas importantes com 1 clique (com explicação em tooltip `?`), colagem em massa de `@usuários` e backup/restauração em JSON.
- **Seleção super prática:** caixinha de seleção ao lado da foto, clique em qualquer área da linha, **Shift + Clique** para selecionar intervalos, botões **Selecionar página**, **Selecionar todos**, **Até o limite de hoje** e barra flutuante de ações no rodapé.
- **Unfollow individual em 2 cliques:** botão isolado no canto direito da linha com confirmação rápida (*"Tem certeza? Sim"*) para evitar cliques acidentais.
- **Proteção anti-bloqueio:** pausas humanizadas com variação aleatória, limite diário configurável (padrão: 20 unfollows/dia), escaneamento resumível e freio de emergência automático.
- **Relatório automático no Gmail (gratuito):** agendamento semanal, quinzenal, mensal ou diário usando seu próprio Google Apps Script (botão de copiar código integrado nas Configurações).
- **Exportação rápida:** baixe a aba atual em CSV (pronto para Excel PT-BR) ou copie todos os `@usuários` em 1 clique.

## Atalhos de teclado

- `Esc` — fecha o modal de Configurações ou o painel principal
- `/` — foca direto na barra de busca
- `Shift + Clique` — seleciona um intervalo de contas de uma vez

## Instalação rápida (Chrome ou Edge)

1. Baixe este repositório (botão **Code → Download ZIP**) e descompacte em uma pasta fixa no seu computador.
2. Abra `chrome://extensions` no Chrome (ou `edge://extensions` no Edge).
3. Ative o **Modo do desenvolvedor**.
4. Clique em **Carregar sem compactação** e selecione a pasta `extension`.
5. Fixe o **InstaRadar** na barra do navegador, abra o Instagram logado na sua conta e clique no ícone da extensão.

Para configurar o envio gratuito de relatórios por Gmail, siga o passo a passo em [GUIA_INSTALACAO.md](GUIA_INSTALACAO.md).

## Privacidade e transparência

- O InstaRadar roda **exclusivamente no seu navegador**, usando apenas a sua sessão já logada no Instagram.
- Nenhuma senha, token ou lista de seguidores é enviada para terceiros.
- O envio de e-mail é opcional e usa um script na **sua própria conta Google**.
- **Nota:** o Instagram não disponibiliza dados de "quem visitou seu perfil", portanto o InstaRadar exibe apenas informações reais da sua conta.

## Testes

Com Node.js 18+ instalado:

```bash
node --test tests/core.test.js
```

## Licença

MIT — consulte [LICENSE](LICENSE).
