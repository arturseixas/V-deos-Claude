# Himitsu no GitHub Pages (com Firebase)

O site fica em [`docs/`](../docs) e roda inteiro no navegador. O GitHub Pages só serve os arquivos, e o **Firebase** faz o papel de servidor:

| Recurso | Serviço do Firebase |
| --- | --- |
| Contas (usuário + senha) | Authentication |
| Contatos, conversas, mensagens, notificações, "digitando", visto | Cloud Firestore (tempo real) |
| Fotos, vídeos e fotos de perfil | Cloud Storage |

Esta pasta guarda as **regras de segurança** (`firestore.rules`, `storage.rules`), o script que empacota o SDK do Firebase em `docs/vendor/firebase.js` e os testes das regras.

## Passo a passo (uns 15 minutos)

### 1. Criar o projeto no Firebase

1. Acesse https://console.firebase.google.com e clique em **Criar projeto** (o Google Analytics pode ficar desligado).
2. Na página do projeto, clique no ícone **`</>` (Web)** para adicionar um app da Web. Dê o nome "Himitsu". Não precisa marcar o Firebase Hosting.
3. O console mostra um bloco `const firebaseConfig = { ... }`. **Guarde esses valores**: eles vão no passo 5.

### 2. Ativar o login

**Build → Authentication → Começar → Sign-in method → E-mail/senha → Ativar → Salvar.**

O Himitsu usa nome de usuário e senha. Por baixo, cada conta vira um e-mail interno (`usuario@users.himitsu.app`), então não existe "esqueci a senha" por e-mail.

### 3. Criar o banco (Firestore)

1. **Build → Firestore Database → Criar banco de dados**. Escolha um local (por exemplo `southamerica-east1`, São Paulo) e o **modo de produção**.
2. Abra a aba **Regras**, apague o conteúdo, cole o arquivo [`firestore.rules`](firestore.rules) inteiro e clique em **Publicar**.

### 4. Ativar o Storage (fotos e vídeos)

> Desde o fim de 2024 o Firebase exige o **plano Blaze** (pago por uso, pede cartão) para usar o Storage. A cota gratuita do Blaze (5 GB armazenados, 100 GB de download por mês) costuma bastar para um grupo de amigos. Dá para criar um alerta de orçamento em *Uso e faturamento*.
>
> Se não quiser ativar o Blaze, o resto funciona normalmente (texto, temporárias, contatos, grupos, notificações). Só o envio de fotos e vídeos mostra um aviso de erro.

1. **Build → Storage → Começar** (o console oferece mudar para o Blaze, se preciso). Use o mesmo local do Firestore.
2. Aba **Regras**: cole [`storage.rules`](storage.rules) e **Publique**. O console pode pedir permissão para o Storage consultar o Firestore. Aceite, porque as regras checam quem é membro de cada conversa.

### 5. Colocar a configuração no site

Edite [`docs/js/config.js`](../docs/js/config.js) com os valores do passo 1 (pode ser direto no GitHub, pelo ícone de lápis):

```js
export const firebaseConfig = {
  apiKey: 'AIza...',
  authDomain: 'seu-projeto.firebaseapp.com',
  projectId: 'seu-projeto',
  storageBucket: 'seu-projeto.firebasestorage.app',
  messagingSenderId: '123...',
  appId: '1:123...:web:abc...',
};
```

Esses valores **não são secretos**: ficam visíveis em qualquer site que usa Firebase. Quem protege os dados são as regras de segurança.

### 6. Publicar no GitHub Pages

No repositório: **Settings → Pages → Build and deployment**

- **Source:** Deploy from a branch
- **Branch:** a branch onde está o Himitsu, pasta **`/docs`** → **Save**

Em um ou dois minutos o site aparece em `https://<seu-usuario>.github.io/<nome-do-repositório>/`. Para o endereço terminar em `/himitsu/`, renomeie o repositório para `himitsu` (Settings → General → Repository name).

### 7. Autorizar o domínio (recomendado)

**Authentication → Configurações → Domínios autorizados → Adicionar domínio** → `<seu-usuario>.github.io`.

### Opcional: limpeza automática garantida

As mensagens temporárias somem da tela na hora e são apagadas do banco pelos aparelhos dos participantes. Como reforço, para o caso de ninguém abrir a conversa:

**Firestore → TTL (Time-to-live) → Criar política**: grupo de coleções `messages`, campo `deleteAt`. O Firebase apaga sozinho, em até 24 h, as mensagens vencidas que sobrarem.

## Como funcionam as mensagens temporárias

- O tempo é por conversa: 30 s, 5 min, 1 h, 24 h ou 7 dias.
- As regras obrigam cada mensagem nova a usar o tempo da conversa. Ninguém consegue mandar uma mensagem "permanente" com o modo ativado.
- Quando o tempo acaba, a mensagem some da tela e qualquer participante pode apagá-la do banco, junto com a foto ou o vídeo do Storage. Antes disso, só quem enviou pode apagar.

## Desenvolvimento local

Precisa de Node.js 20+ e Java 11+ (para os emuladores).

```bash
cd himitsu-firebase
npm install
npm run emulators          # Auth, Firestore e Storage locais
```

Em outro terminal, sirva a raiz do repositório e abra o site com `?emulator`:

```bash
python3 -m http.server 5500
# http://localhost:5500/docs/?emulator
```

Testes das regras de segurança (com os emuladores rodando):

```bash
npm run test:rules
```

Para atualizar o SDK do Firebase empacotado: `npm run build:sdk`.

## Limitações

- As notificações do sistema chegam com o navegador aberto, mesmo em segundo plano. Com o navegador fechado seria preciso o Firebase Cloud Messaging com Cloud Functions, que não está incluído.
- Os links de fotos e vídeos são longos e aleatórios, e só os participantes da conversa os recebem. Quem tiver o link, porém, consegue abrir o arquivo até a mensagem ser apagada.
- As mensagens não têm criptografia de ponta a ponta. Ficam protegidas pelas regras do Firebase e pelo HTTPS.
- A busca de pessoas é pelo começo do @usuário.
