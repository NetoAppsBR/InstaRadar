# Guia de Instalação e Uso — InstaRadar (PT-BR)

Este pacote traz a extensão **InstaRadar** pronta para **Google Chrome** ou **Microsoft Edge**, 100% em português, com painel rápido de seguidores, histórico de quem deixou de seguir, novos seguidores, fãs, proteção anti-bloqueio e envio automático de relatórios para o seu Gmail.

## Parte 1: Instalar a extensão no Chrome ou Edge (1 minuto)

1. **Descompacte** o arquivo `.zip` em uma pasta fixa no seu computador (por exemplo, `Documentos\InstaRadar`). *Não apague essa pasta depois de instalar.*
2. Abra o **Google Chrome** e digite na barra de endereço: `chrome://extensions` *(no Microsoft Edge, digite `edge://extensions`)*.
3. Ative a chave **Modo do desenvolvedor**.
4. Clique em **Carregar sem compactação** (ou *Carregar descompactada*) e selecione a pasta **`extension`** dentro da pasta descompactada.
5. Clique no ícone de quebra-cabeça no topo do navegador e fixe o **InstaRadar** na barra.

## Parte 2: Configurar o envio gratuito de e-mail (Gmail)

Para receber o relatório direto no seu Gmail **sem pagar nada e sem compartilhar sua senha**, use o Google Apps Script da sua própria conta Google:

1. Abra o painel do **InstaRadar** no Instagram, clique em **⚙️ Configurações** e clique em **📋 Copiar código Gmail** *(ou abra o arquivo `google-apps-script/enviar_email_unfollow.gs` deste pacote)*.
2. Acesse `script.google.com` logado na sua conta Gmail e clique em **Novo projeto**.
3. Apague o código inicial, cole o código copiado e clique em **Salvar**.
4. Clique em **Implantar → Nova implantação**:
   - Tipo: **App da Web**.
   - **Executar como:** `Eu (seu e-mail)`.
   - **Quem pode acessar:** `Qualquer pessoa`.
5. Clique em **Implantar**, autorize o envio de e-mail pela sua própria conta (se aparecer o aviso padrão do Google para scripts pessoais, clique em *Avançado → Acessar projeto sem título*) e **copie a URL gerada**.

## Parte 3: Ligar o alerta automático

1. Volte em **⚙️ Configurações** no painel do **InstaRadar**.
2. Cole a URL do Google Apps Script no campo indicado e clique em **✉️ Testar e-mail** para confirmar o recebimento no Gmail.
3. Marque **Ativar verificação periódica automática em segundo plano** e escolha a frequência (padrão: **Semanal — a cada 7 dias**).
4. Clique em **Salvar Configurações**.
5. Faça seu primeiro clique em **🔍 Escanear Agora** para criar a base inicial dos seus seguidores. A partir do próximo escaneamento, qualquer alteração aparecerá nas abas **Deixaram de seguir** e **Novos seguidores** e será enviada para o seu e-mail.

## Dicas de segurança

- Mantenha o limite diário em até **20 unfollows por dia** (padrão).
- Se o Instagram sinalizar limite temporário, o **Freio de Emergência** pausa tudo automaticamente e salva o progresso para você clicar em **▶ Retomar escaneamento** após a pausa de segurança.
- Para a checagem automática rodar, basta manter sua conta do Instagram logada no navegador do PC. Se o computador estiver desligado no dia marcado, a extensão executa na próxima vez que o navegador abrir.
