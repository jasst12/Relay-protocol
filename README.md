# RELAY PROTOCOL

Кооперативная игра для двух игроков на **разных устройствах**: один — **Оператор** (видит устройство с модулями, но не знает правил), второй — **Эксперт** (читает секретное руководство, но не видит устройство). Побеждает только общение.

**Стек:** React 19 · TypeScript · Vite · Tailwind CSS 4 · Firebase Realtime Database + Anonymous Auth · WebRTC (голос) · Vercel · PWA.
Supabase не используется. Всё работает на бесплатном тарифе Firebase **Spark**.

---

## Возможности

- 10 типов головоломок (символы, цветные провода, тумблеры, числовой шлюз, таблицы позывных, оптическая последовательность, релейная логика, распознавание образов, шифры, память). У каждого — свои правила, 3 уровня сложности, несколько вариантов генерации.
- **Руководство генерируется заново для каждой партии** (таблицы, колонки, цветовые соответствия, формулы). Оператор физически не может найти ответ в клиентском коде — правила и решения лежат в узле `secret`, доступном только Эксперту.
- Интерактивное руководство: оглавление, поиск с подсветкой, пошаговые инструкции, таблицы, символы, цвета, примеры.
- Этапы, бонус времени, штраф 15 с за ошибку, лимит ошибок, победа/поражение, экран результатов с оценкой (S–F).
- Прогресс: 5 уровней (Тренировка → Протокол Ноль), открываемые уровни и испытания (Спринт, Без права на ошибку, Марафон), рекорды, статистика, история.
- Комнаты с 5-символьным кодом, ссылка-приглашение (`/?room=XXXXX`), роли, готовность, реванш со сменой ролей.
- Переподключение, восстановление сессии после перезагрузки, защита от третьего игрока и от двойной отправки.
- Голосовая связь WebRTC (без записи), mute, индикатор уровня, режим «только слушать» при отказе в микрофоне, автопереподключение.
- Процедурная музыка и звуки (WebAudio, без файлов), раздельные ползунки музыки и эффектов, вибрация.
- Режим «Одно устройство» (тренировка и обучение без интернета).
- PWA (установка на Android / iOS / ПК), адаптивный интерфейс.

---

## 1. Установка зависимостей

```bash
npm install
```

## 2. Создание Firebase-проекта

1. Откройте <https://console.firebase.google.com> → **Add project** (Google Analytics не нужен).
2. В **Project settings → General → Your apps** нажмите **Web (`</>`)**, зарегистрируйте приложение и скопируйте `firebaseConfig`.

## 3. Realtime Database

1. **Build → Realtime Database → Create database**. Выберите регион, режим **Locked mode** (правила мы зададим ниже).
2. Скопируйте URL базы (`https://<project>-default-rtdb.<region>.firebasedatabase.app`).

## 4. Authentication

**Build → Authentication → Get started → Sign-in method → Anonymous → Enable.**
Игроки входят анонимно, UID сохраняется между перезагрузками (это используется для восстановления сессии).

Добавьте домен Vercel (и `localhost`) в **Authentication → Settings → Authorized domains**.

## 5. Security Rules

Готовые правила лежат в [`database.rules.json`](./database.rules.json).

Через консоль: **Realtime Database → Rules** → вставьте содержимое файла → **Publish**.
Или через CLI:

```bash
npm i -g firebase-tools
firebase login
firebase use --add          # выберите проект
firebase deploy --only database
```

### Что обеспечивают правила

| Требование | Реализация |
| --- | --- |
| База не открыта | Корневые `.read/.write = false`, доступ только к конкретным путям |
| Нельзя перебирать комнаты | `roomIndex` читается только по точному коду (`roomIndex/$code`), листинг запрещён |
| Только участники читают комнату | `meta`, `players`, `roles`, `public`, `rtc` читаются при наличии `players/{uid}` |
| Максимум 2 игрока | `players/$uid` — `newData.parent().numChildren() <= 2` |
| Одна роль на человека | `roles/{operator,expert}` захватываются транзакцией; правило запрещает держать обе роли |
| Ответы скрыты от Оператора | `secret` читается/пишется **только** текущим Экспертом |
| Оператор не может подделать состояние | `public` пишет только Эксперт; Оператор пишет лишь `actions/$id` (валидируемые, только в статусе `playing`) и поражение по таймауту (`now >= startedAt + durationMs`) |
| Валидация данных | `.validate` на всех полях, `$other: false` — лишние ключи запрещены |
| Нет «вечных» комнат | Последний вышедший удаляет комнату; клиенты отказываются входить в комнаты старше 6 ч; серверный скрипт чистки (см. ниже) |

### Модель авторитета

Эксперт — «сервер» партии (Spark-план не включает Cloud Functions): Оператор отправляет действие в `actions`, клиент Эксперта проверяет его по секретным данным, обновляет `public` (с учётом версии модуля `rev` — устаревшие/повторные нажатия отбрасываются) и удаляет действие. Таймер строится на `serverTimestamp` + `serverTimeOffset`, конец игры по времени фиксируется транзакцией, поэтому не может произойти дважды.

### Схема базы

```
roomIndex/{code}            { host, createdAt }
rooms/{code}/meta           { hostUid, createdAt, config:{ tier, challenge } }
rooms/{code}/players/{uid}  { name, joinedAt, online, ready, lastSeen }
rooms/{code}/roles          { operator: uid, expert: uid }
rooms/{code}/public         { game:{status,stage,strikes,durationMs,startedAt,...}, modules:{id:{type,status,rev,err,face}} }
rooms/{code}/secret         { rules:{type: json}, mem:{moduleId: json} }       ← только Эксперт
rooms/{code}/actions/{id}   { uid, m, rev, p, ts }                             ← пишет Оператор, читает Эксперт
rooms/{code}/rtc            { offer, answer, ice/*, ready/{uid}, restart }     ← сигналинг WebRTC
```

### Очистка старых комнат

Realtime Database не имеет TTL. Для периодической очистки используйте [`scripts/cleanup-rooms.mjs`](./scripts/cleanup-rooms.mjs) (Admin SDK, ключ сервис-аккаунта **никогда не кладётся во frontend**) — например, GitHub Actions по расписанию или cron.

## 6. Конфигурация Firebase

```bash
cp .env.example .env
```

Заполните `VITE_FIREBASE_*` значениями из шага 2–3. Это публичные идентификаторы клиента, не секреты — защита данных обеспечивается правилами. Файл `.env` в git не коммитится.

Необязательно: `VITE_TURN_URL`, `VITE_TURN_USERNAME`, `VITE_TURN_CREDENTIAL` — TURN-сервер для голоса за строгими NAT (по умолчанию используются публичные STUN-серверы Google; приложение без голоса полностью играбельно).

## 7. Запуск локально

```bash
npm run dev        # режим разработки
npm run build      # продакшн-сборка в dist/
npm run preview    # просмотр сборки
npx --yes tsx scripts/selftest.ts   # проверка решаемости: 1200 сгенерированных партий решаются перебором
```

Для теста с двумя игроками откройте игру в двух разных профилях/устройствах (анонимные UID у них разные). Микрофон в браузерах работает только по HTTPS или на `localhost`.

## 8. Публикация через Vercel

1. Загрузите репозиторий на GitHub.
2. <https://vercel.com> → **Add New → Project** → импортируйте репозиторий (Framework: Vite определяется автоматически; `vercel.json` уже настроен).
3. В **Settings → Environment Variables** добавьте все `VITE_FIREBASE_*` (и при необходимости `VITE_TURN_*`).
4. **Deploy**. Добавьте полученный домен в Firebase Authentication → Authorized domains.

Или через CLI: `npx vercel --prod`.

---

## Упаковка в APK (Android)

Проект — обычное PWA, поэтому его можно упаковать:

- **Bubblewrap / PWABuilder** (Trusted Web Activity): `npx @bubblewrap/cli init --manifest https://<ваш-домен>/manifest.webmanifest`, затем `bubblewrap build`.
- **Capacitor**: `npm i @capacitor/core @capacitor/cli @capacitor/android && npx cap init && npx cap add android && npm run build && npx cap copy && npx cap open android` (в `capacitor.config` укажите `webDir: "dist"`). Для голоса добавьте разрешение `RECORD_AUDIO`.

## Структура проекта

```
src/game/          движок, генераторы, 10 модулей (src/game/modules/*), UI-кит
src/net/           Firebase (auth, комнаты, useRoom), кодек состояния, WebRTC-голос
src/audio/         процедурная музыка и эффекты
src/screens/       меню, создание/вход, лобби/роли, игра, результат, статистика, настройки, обучение
src/components/    устройство оператора, руководство эксперта, голосовая панель
database.rules.json  Security Rules       scripts/  чистка комнат, selftest
```
