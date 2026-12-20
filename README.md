# LoveGram ❤️

Месенджер у стилі Telegram (особисті чати, групи, реалтайм, файли) з **вбудованим LoveAI** —
твоїм дипломним AI-асистентом — як звичайним контактом у списку чатів.

Побудований на тій самій архітектурі, що й диплом LoveAI: **Express + PostgreSQL/JSON dual-mode
+ Groq API**, тепер розширений WebSocket-сервером для реалтайму.

## Що вміє

- 🔐 Реєстрація/логін (username або email), сесії, email-верифікація й відновлення пароля (опційно)
- 💬 Особисті чати + групи (ролі owner/admin/member, додавання/видалення учасників, вихід)
- ⚡ Реалтайм через WebSocket: нові повідомлення, "друкує…", онлайн/офлайн, прочитано (✓✓)
- ❤️ **LoveAI прямо в списку контактів** — той самий Groq Llama 3.3 70B / 3.1 8B (перемикач
  Fast/Smart у шапці чату), стиснення історії після 28 повідомлень — усе як у дипломі
- 🖼️ Генерація зображень у чаті з ботом: `/img кіт-космонавт у стилі акварелі`
- 🎨 **Окрема сторінка "Студія зображень"** (`/studio.html`) — повноцінний генератор з пресетами
  стилю, розміром/кількістю/кроками, історією генерацій та кнопкою "Надіслати в чат"
- 📥 **Імпорт фото за посиланням** (Instagram-пост чи будь-яке публічне фото) — працює як
  прев'ю посилань у Telegram: береться лише публічний `og:image` зі сторінки, без входу в
  акаунт. Імпортоване фото можна скачати, поставити як аватар або надіслати в чат
- 🗜️ Автоматичне стиснення зображень (`sharp`): фото — до 1920px, аватари — до 512px,
  без цього кожне фото з телефону чи Instagram важило б по 5-10MB
- 📎 Файли й фото (drag&drop, вставка з буфера, до 25MB)
- ✏️ Редагування/видалення своїх повідомлень, відповіді (reply) з цитатою
- 🌗 Темна/світла тема в тому ж рожево-неоновому стилі, що й оригінальний LoveAI
- 📱 Адаптивна верстка (мобільна навігація назад/вперед між списком чатів і діалогом)

## Швидкий старт

```bash
npm install
cp .env.example .env
npm start
```

Відкрий **http://localhost:3000** — все запрацює одразу на JSON-файловому сховищі
(`./data/`), без жодних додаткових налаштувань. Перший зареєстрований користувач одразу
отримає чат з LoveAI.

### Щоб оживити LoveAI

```env
LOVEAI_PROVIDER=auto
GROQ_API_KEY=gsk_...
GEMINI_API_KEY=
OPENROUTER_API_KEY=
```

LoveAI підтримує OpenAI-compatible провайдерів: Groq, Gemini, OpenRouter або власний endpoint.
`auto` бере перший доступний ключ у такому порядку: Groq -> Gemini -> OpenRouter -> custom.
Без ключа бот відповідає ввічливою заглушкою замість AI-тексту — решта месенджера працює повністю.

Моделі можна змінювати без коду:

```env
LOVEAI_FAST_MODEL=
LOVEAI_SMART_MODEL=
LOVEAI_SUMMARY_MODEL=
```

### Генерація зображень (`/img ...`)

```env
NVIDIA_API_KEY_IMG=...
```

### Media Saver extractor

Прямые `.mp4`, `.mp3`, `.jpg` и похожие файлы LoveGram сохраняет сам. Для ссылок YouTube, TikTok, Instagram и SoundCloud нужен отдельный локальный модуль:

```bash
npm run extractor:start
```

```env
MEDIA_EXTRACTOR_URL=http://127.0.0.1:4001
MEDIA_EXTRACTOR_TOKEN=change-this-local-secret
```

Модуль находится в `media-extractor/`. Для реального скачивания ему нужны `yt-dlp` и `ffmpeg`.

### PostgreSQL (опційно — інакше JSON-файли)

```bash
psql -U postgres -f schema.sql
```
```env
DATABASE_URL=postgres://user:password@localhost:5432/lovegram
```

## Структура проєкту

```
server.js               # точка входу: express + http + ws
db.js                    # dual-mode сховище (Postgres / JSON) — як у LoveAI
auth.js                  # реєстрація/логін/сесії/профіль/пошук користувачів
store.js                 # розмови/учасники/повідомлення (dual-mode)
bot.js                    # LoveAI: Groq-чат + компресія історії + /img
imagegen.js               # спільна Flux-генерація (бот + Студія)
linkimport.js              # імпорт фото за посиланням (og:image, SSRF-захист)
imageOptimize.js           # sharp: ресайз/стиснення фото й аватарів
ws.js                     # WebSocket: presence, typing, доставка подій
routes/
  auth.routes.js          # /auth/*
  users.routes.js         # /api/users/*
  conversations.routes.js # /api/conversations/*
  messages.routes.js      # /api/conversations/:id/messages, /api/messages/:id
  upload.routes.js        # /api/upload (multer + sharp)
  studio.routes.js         # /api/studio/generate, /api/studio/import
public/
  login.html, index.html, studio.html
  css/style.css
  js/api.js, socket.js, render.js, main.js, login.js, studio.js
schema.sql                # повна PostgreSQL-схема
```

## Деплой

Той самий флоу, що й для LoveAI/Сундучок — контейнеризується без змін:

```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
EXPOSE 3000
CMD ["node", "server.js"]
```

Або напряму на Render/Railway: `npm install` як build command, `node server.js` як start
command, і ті самі змінні середовища з `.env.example`.

## Що можна докрутити далі

- Push-нотифікації (Web Push) для повідомлень, коли вкладка закрита
- Стрімінг відповіді LoveAI по токенах (зараз бот "друкує…", потім надсилає повне
  повідомлення — простіше й надійніше для WS, але без токен-стрімінгу)
- Голосові повідомлення (можна перевикористати `sd.Stream`-підхід із VoiceForge)
- PWA-обгортка для встановлення на телефон (як обговорювали для Сундучка)
