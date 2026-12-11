# Himitsu 秘密

Chat em tempo real para amigos: texto, fotos, vídeos, mensagens temporárias, contatos e notificações.
*Himitsu* quer dizer "segredo" em japonês.

![Conversa com mensagens temporárias](docs/screenshots/conversa.jpg)

## Funcionalidades

- **Mensagens de texto** com links clicáveis, indicador de "digitando…" e confirmação de leitura (✓ enviada, ✓✓ vista).
- **Fotos e vídeos**: anexar pelo clipe, colar (Ctrl+V) ou arrastar para a conversa. Prévia antes de enviar, legenda, barra de progresso e visualizador de fotos em tela cheia. Até 100 MB por arquivo (JPG, PNG, GIF, WebP, AVIF, MP4, WebM, MOV).
- **Mensagens temporárias** por conversa: 30 s, 5 min, 1 h, 24 h ou 7 dias. Cada mensagem mostra a contagem regressiva e, quando o tempo acaba, some para todos e é apagada do servidor, inclusive o arquivo de foto ou vídeo.
- **Contatos**: busca por @usuário, convites de amizade (aceitar, recusar, cancelar), presença online e "visto por último", remover contato.
- **Grupos**: criar com seus contatos, renomear, adicionar pessoas, sair.
- **Notificações**:
  - central de notificações (sininho) com convites recebidos, convites aceitos e grupos novos;
  - toasts dentro do app e contadores de não lidas por conversa e no título da aba;
  - notificações do sistema (via service worker) quando o app está em segundo plano, e clicar nelas abre a conversa;
  - som de aviso, opção de esconder o conteúdo nos avisos e silenciar conversas específicas.
- **Perfil**: foto, nome e recado. Tema escuro (Sumi) e claro (Washi). Layout responsivo e instalável como app (PWA).
- Apagar as próprias mensagens para todos.

## Como rodar

Requer **Node.js 22 ou mais novo**.

```bash
cd himitsu
npm install
npm start
```

Abra http://localhost:3000. Para testar a conversa entre duas pessoas, use duas janelas (uma delas anônima) e crie uma conta em cada.

Quer dados de exemplo? Rode `npm run seed` antes de `npm start`. São criados os usuários `ana`, `bruno`, `carla` e `diego`, todos com a senha `himitsu123`.

### Com Docker

```bash
docker build -t himitsu ./himitsu
docker run -p 3000:3000 -v himitsu-data:/data himitsu
```

### Variáveis de ambiente

| Variável | Padrão | Para quê |
| --- | --- | --- |
| `PORT` | `3000` | Porta HTTP |
| `DATA_DIR` | `./data` | Onde ficam o banco SQLite e os arquivos enviados |
| `MAX_UPLOAD_MB` | `100` | Tamanho máximo de foto/vídeo |
| `COOKIE_SECURE` | — | Use `1` quando o app estiver atrás de HTTPS |

> Notificações do sistema e instalação como app exigem HTTPS (ou `localhost`). Em produção, coloque o Himitsu atrás de um proxy com TLS (Caddy, Nginx) e defina `COOKIE_SECURE=1`.

## Stack

- **Servidor:** Node.js, Express 5, Socket.IO (tempo real), SQLite via better-sqlite3, Multer (uploads).
- **Cliente:** HTML, CSS e JavaScript puros em módulos ES, sem etapa de build. Service worker para notificações e manifesto PWA.
- **Paleta "Sumi & Shu":** nanquim `#12111A`, vermelhão de carimbo `#F2594B` → sakura `#E8467C`, âmbar `#FFB547` para o que é temporário e menta `#3CD69B` para "online". Fonte: Plus Jakarta Sans (servida localmente).

```
himitsu/
├── server/
│   ├── index.js      # HTTP, Socket.IO, presença, rota de mídia protegida
│   ├── api.js        # REST: autenticação, perfil, contatos, conversas, mensagens, notificações
│   ├── model.js      # consultas, serialização, criação de mensagens e notificações
│   ├── expiry.js     # varredor que apaga mensagens temporárias vencidas
│   ├── auth.js       # senhas (scrypt) e sessões por cookie httpOnly
│   ├── db.js         # esquema SQLite
│   └── config.js
├── public/           # cliente (index.html, css/, js/, sw.js, manifest)
└── scripts/seed.js   # dados de exemplo
```

## Segurança e privacidade

- Senhas com scrypt e sal; sessão em cookie `httpOnly` + `SameSite=Lax`.
- Fotos e vídeos só são servidos para quem é membro da conversa; quem está fora recebe 404.
- Só formatos de imagem e vídeo da lista são aceitos (SVG é recusado), e a mídia é servida com `nosniff` e CSP restritiva.
- Todo texto de usuário entra na página como texto, nunca como HTML.
- Mensagem individual só é aceita entre contatos.

Limitações conhecidas: as notificações do sistema funcionam com o navegador aberto (em primeiro ou segundo plano). Avisos com o navegador totalmente fechado exigiriam Web Push com chaves VAPID, que não está incluído. As mensagens são protegidas em trânsito pelo HTTPS do seu servidor, mas não têm criptografia de ponta a ponta.

## Mais telas

| Notificações | Celular (tema claro) |
| --- | --- |
| ![Notificações](docs/screenshots/notificacoes.jpg) | ![Grupo no celular](docs/screenshots/celular-grupo.jpg) |
