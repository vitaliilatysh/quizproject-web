# Quiz Project Web

React-клієнт для [Quiz Project API](https://github.com/vitaliilatysh/quizproject):
каталог тестів, проходження, історія результатів і адміністративна панель.

Публічний застосунок: [https://quizyourself.org/](https://quizyourself.org/).

## Можливості

- Каталог із серверним пошуком, фільтром складності та пагінацією.
- Реєстрація, вхід, профіль, зміна пароля й тихе оновлення JWT.
- Початок і відновлення спроби, таймер за серверним часом, збереження відповідей у вкладці.
- Автоматичне завершення за дедлайном, повтор відправки після помилки й захист від подвійного submit.
- Історія результатів із пагінацією та підсумками за всі спроби.
- Адміністрування предметів, тестів, запитань, користувачів і результатів.
- Архівування тестів зі збереженням розпочатих спроб та історії результатів.
- Зміна адреси API без повторної збірки.
- Адаптивний мінімалістичний інтерфейс, клавіатурна навігація й режим зменшеної анімації.

## Технології

React 19, TypeScript 7, Vite 8 і власні CSS-стилі.
Unit-тести виконуються через Node.js test runner, esbuild і happy-dom;
наскрізні — через Playwright / Chromium. SonarCloud перевіряє quality gate.

Точні версії та команди: [package.json](package.json).
OpenAPI tooling має окремі [package.json](tools/openapi/package.json) і lockfile.

## Локальний запуск

Використовуйте Node.js 24 — ту саму версію, що в CI та Docker build.
API, MySQL і Redis запускаються за [інструкцією backend](https://github.com/vitaliilatysh/quizproject#локальний-запуск).

~~~bash
npm ci
npm run dev
~~~

Frontend: `http://127.0.0.1:4173`. Початковий `runtime-config.js` вказує на
`http://localhost:8081`. Щоб користуватися Vite proxy зі спільним origin,
на сторінці **Налаштування** задайте адресу API `http://127.0.0.1:4173`.
Vite проксує `/api` на `http://127.0.0.1:8081`; ціль проксі можна змінити:

~~~bash
QUIZ_API_PROXY_TARGET=http://127.0.0.1:9090 npm run dev
~~~

Для прямого звернення до окремого API задайте адресу на сторінці **Налаштування**
або в [public/runtime-config.js](public/runtime-config.js):

~~~js
globalThis.QUIZ_PROJECT_API_URL = "https://api.example.com";
~~~

Збережена в **Налаштуваннях** адреса має пріоритет перед `runtime-config.js`.
Для прямого підключення `CORS_ALLOWED_ORIGINS` backend має містити точний origin frontend,
наприклад `http://127.0.0.1:4173`. У production Compose runtime-конфігурація
використовує `location.origin`, а Caddy проксує `/api`.

## Структура

~~~text
src/
  app/                 # навігація, помилки, toast і фонове оновлення сесії
  api/                 # спільний transport і API-модулі за областями
  components/          # екрани й спільні presentation-компоненти
  features/
    account/           # профіль та історія результатів
    admin/             # екран, контракти, дані та мутації адміністрування
    attempts/          # спроби, дедлайни й збережені відповіді
    auth/              # сесія, вхід, реєстрація та зміна пароля
    catalogue/         # пошук, фільтри й пагінація
    settings/          # адреса API та перевірка з'єднання
  generated/api.d.ts   # типи, згенеровані з OpenAPI
  App.tsx              # композиція екранів і feature hooks
  api.ts               # публічний фасад API-клієнта
  types.ts             # aliases згенерованих DTO й frontend-композиції
  session.ts           # сесія, налаштування та локальні чернетки
  clock.ts             # поправка на серверний час
contract/              # OpenAPI snapshot і SHA його джерела
tools/openapi/         # ізольоване оточення генератора
tests/                 # unit-тести та DOM/JSX support
e2e/                   # Playwright-сценарії
scripts/               # покриття й підготовка production-збірки
deploy/                # nginx, DigitalOcean Compose і довідкові Kubernetes-маніфести
~~~

Стан сценаріїв належить feature hooks; `App.tsx` з'єднує їх з екранами.
Після адміністративних змін перезапитуються колекції, визначені `ADMIN_INVALIDATES`.
Адміністративні тести, користувачі та результати читаються сторінками по 20 записів.
Перехід сторінками тестів перезапитує лише їхній список; редактор запитань працює
з тестами поточної сторінки й очищає чернетку при зміні обраного тесту.
Після створення тесту відкривається остання сторінка, після спорожнення останньої — попередня.
Цей фронтенд потрібно розгорнути перед backend PR #169, який обмежує сторінку за замовчуванням.
Пошук і фільтри каталогу застосовує backend; запізніла відповідь попереднього запиту
не замінює актуальний результат.

Vite виділяє React в окремий кешований чанк; екран адміністратора завантажується
динамічно. `npm run build` створює статику в `dist/client` і запускає
`scripts/prepare-hosting.mts` для перевірки збірки та підготовки Sites/Cloudflare entrypoint.

## Перевірки

Для повної локальної перевірки встановіть залежності обох оточень:

~~~bash
npm ci
npm run api:setup
npm run check
~~~

| Команда | Що перевіряє |
| --- | --- |
| `npm run api:check` | відповідність контракту й згенерованих типів |
| `npm run api:test` | тести генератора |
| `npm run typecheck` | TypeScript |
| `npm run format:check` / `npm run format` | перевірка / виправлення форматування TypeScript |
| `npm run lint` | oxlint |
| `npm test` | unit-тести API, компонентів, hooks і сценаріїв |
| `npm run coverage:check` | 100% зіставлених із джерелом рядків, 100% функцій, щонайменше 96% гілок |
| `npm run coverage:sonar` | ті самі пороги плюс `coverage/lcov.info` для SonarCloud |
| `npm run build` | production-збірка |

`npm run check` послідовно виконує перевірку контракту, тести генератора, типи,
форматування, lint, unit-тести з покриттям і build.
Покриття рядків рахує `scripts/coverage-lines.mts` за source maps;
`npm run coverage` дає діагностичний звіт без порогів.

### OpenAPI та TypeScript

`src/generated/api.d.ts` генерується з `contract/openapi.json`;
SHA backend записаний у `contract/source.json`. DTO вручну не дублюються.

`openapi-typescript@7` потребує TypeScript 5, тому `tools/openapi`
використовує **TypeScript 5.9.3**, а застосунок — **TypeScript 7**.
`npm run api:setup` встановлює це окреме dev-оточення; для `dev` і `build`
воно не потрібне. Dependabot ігнорує major-оновлення TypeScript лише в
`/tools/openapi`, щоб зберегти сумісність генератора.

Оновлення контракту з сусіднього checkout backend:

~~~bash
cd ../quizproject
./gradlew test --tests '*OpenApiExportTest' --no-daemon
BACKEND_SHA=$(git rev-parse HEAD)
cd ../quizproject-web
npm run api:setup
npm run api:generate -- --schema ../quizproject/build/openapi/openapi.json --source "$BACKEND_SHA"
npm run api:check
npm run typecheck
~~~

Закомітьте `contract/openapi.json`, `contract/source.json` і
`src/generated/api.d.ts` разом. Без аргументів `api:generate` відновлює типи
зі snapshot; `api:check` нічого не перезаписує.

### Playwright

Наразі **86 сценаріїв у 35 spec-файлах** перевіряють React ↔ Spring Boot ↔ MySQL ↔ Redis:

- реєстрацію, профіль, зміну пароля, refresh і повернення до спроби після нового входу;
- завершення тесту, збережений результат та історію;
- бали 33% і 66%, неповний набір правильних відповідей та зайвий неправильний варіант;
- повторне проходження через UI з окремими спробами, очищеними відповідями та середнім 66.5% → 67% на екрані;
- збереження початкового запитання й оцінювання виданої спроби після редагування або видалення запитання адміністратором;
- збереження відповідей після reload, refresh і виходу/повторного входу;
- дедлайн, поправку на час сервера, відновлення після помилок і подвійний клік;
- обрив зв'язку після збереження результату, повтор автоматичного надсилання до дедлайну та втрату відповіді на refresh без втрати спроби;
- одну спробу на двох пристроях і завершення сесії на іншому пристрої після зміни пароля;
- повідомлення про ліміт запитів (HTTP 429, відповідь підставлена) з часом очікування та повтор у тій самій формі;
- проходження тесту лише з клавіатури, посилання «Перейти до вмісту» й автоматичні перевірки WCAG A/AA (axe);
- шлях студента на екрані телефона: у Chromium завжди, у WebKit за `E2E_WEBKIT=1` (так запускає Full-stack E2E);
- ізоляцію даних між акаунтами та між адресами API;
- серверний пошук і фільтри, перегони запитів каталогу, підсумки головної сторінки;
- адміністративні CRUD, пагінацію й фільтр результатів за датою;
- виправлення неправильного діапазону дат без reload, ізольовану помилку API результатів і повторне завантаження цього розділу;
- оновлення списку предметів після створення нового предмета під час незавершеного запиту результатів;
- актуальний каталог після перейменування або архівування тесту в адмінці зі збереженням browser cache і стану застосунку;
- реальні першу й останню сторінки користувачів і каталогу, лічильники та межі кнопок «Далі/Назад»;
- скидання другої сторінки каталогу після зміни пошуку чи складності;
- точні включні межі «Від/До» для збережених результатів у часовому поясі Europe/Kyiv, порожній діапазон і повернення на першу сторінку після зміни кожної межі;
- відмову самоблокування адміністратора зі збереженням сесії, помилки CRUD HTTP 400/409 і відновлення після виправлення форми;
- скасування видалення предмета чи запитання, архівування тесту й блокування студента без запиту на зміну даних;
- відмову доступу до адмінки гостю та студенту, HTTP 401/403 і збереження чинної сесії;
- помилки реєстрації, входу й зміни пароля та виправлення даних у тій самій формі;
- переходи результатів студента й адміністратора між реальними сторінками, межі pager і незмінні підсумки студента;
- старт обраного гостем тесту після входу або реєстрації без створення зайвої спроби;
- блокування й активацію студента адміністратором, завершення чинної сесії та обов'язковий новий вхід;
- архівування тесту адміністратором під час проходження: приховування з каталогу, відмову нової спроби та збереження виданої спроби й результату;
- захист профілю, історії й виданої спроби від гостя та повернення до запитаної сторінки після входу;
- заборону завершити чужу спробу та ізоляцію рядків, порожньої історії й підсумків результатів між студентами;
- очищення профілю й адмінських даних під час переходу ADMIN → USER після виходу або прямого входу під іншим акаунтом без перезавантаження вкладки.

Для локального прогону потрібні окремі тестові MySQL/Redis, запущений API
із застосованими Flyway-міграціями та користувач із роллю `ADMIN`.
Тести реєструють користувачів і створюють власні дані каталогу.
Створення локального адміністратора описане в
[README backend](https://github.com/vitaliilatysh/quizproject#локальний-запуск).

API має використовувати `JWT_TTL=PT15S`,
`API_RATE_LIMIT_REQUESTS=1000` і `LOGIN_RATE_LIMIT_REQUESTS=100`, як у
[Full-stack E2E](.github/workflows/e2e.yml).
Передайте дані адміністратора через `E2E_ADMIN_USERNAME` і `E2E_ADMIN_PASSWORD`.
Перед запуском набір створює чотири власні тести із запитаннями та окремий предмет;
після запуску архівує ці тести. Пов’язані предмети та історія спроб залишаються
в тестовій базі; остаточне очищення виконується разом із її видаленням.
Назви та ID початкових демотестів не використовуються.
Запускайте E2E на окремій тестовій базі: сценарії створюють користувачів і змінюють дані.
Без облікових даних адміністратора глобальний setup завершує запуск помилкою.
Приклад для Bash:

~~~bash
export E2E_ADMIN_USERNAME=localadmin
read -rsp 'Пароль localadmin: ' E2E_ADMIN_PASSWORD
printf '\n'
export E2E_ADMIN_PASSWORD
npx playwright install chromium
npm run test:e2e
~~~

Для Linux без браузерних бібліотек використайте `npx playwright install --with-deps chromium`.
Playwright сам запускає локальний Vite; поза CI може використати вже запущений сервер.
Два workers виконують різні файли паралельно; сценарії всередині файлу лишаються
послідовними. Фікстури використовують випадкові ідентифікатори, а тести, що
змінюють каталог, працюють зі своїми предметами й квізами.
Тестові адреси задаються через `E2E_WEB_URL` і `E2E_API_URL`.
Перелік без виконання: `npm run test:e2e -- --list`.
CI показує в job summary кількість expected/flaky/unexpected/skipped тестів,
тестів із повторами та окремих повторних спроб. Короткий `summary.json` зберігається
30 днів для кожного нового прогону; він містить SHA тестованого frontend, run ID і номер спроби workflow.
У разі падіння, переривання чи повторної спроби повні HTML/JSON-звіти,
збережені traces, скріншоти, відео та журнали API також зберігаються 30 днів —
навіть коли повтор зробив workflow успішним. Чисті прогони зберігають лише
коротку статистику. Падіння браузерного кроку продовжує блокувати CI.
Це працює для збірки API з коду, опублікованого API та перевірки пари образів;
старіша ревізія тестованого frontend використовує діагностику з ревізії workflow/harness.
Повторне використання готового доказу пари образів не створює нових результатів браузера.

## CI/CD

| Workflow | Запуск | Дія |
| --- | --- | --- |
| [CI](.github/workflows/ci.yml) | PR, push у `main`, вручну; щодня 06:31 UTC | повна перевірка frontend, контракту й вразливостей production-залежностей; щоденний запуск перевіряє контракт з backend `main` і вразливості |
| [SonarQube analysis](.github/workflows/sonarqube.yml) | PR, push у `main`, вручну | LCOV, SonarCloud і блокувальний quality gate |
| [Full-stack E2E](.github/workflows/e2e.yml) | PR, push у `main`, вручну | Playwright проти backend із джерел, MySQL і Redis |
| [E2E against published API image](.github/workflows/e2e-published-image.yml) | push у `main`, PR зі змінами E2E/перевірки/деплою, щодня 03:00 UTC, вручну | Playwright проти підписаного незмінного образу API; результат прив’язаний до SHA фронту та digest API |
| [Container delivery](.github/workflows/container.yml) | PR, push у `main`, вручну | Docker/Compose smoke-тести; публікація, SBOM/provenance і cosign |
| [Dependabot auto-merge](.github/workflows/dependabot-auto-merge.yml) | Dependabot PR | вмикає рідний auto-merge GitHub для patch/minor-оновлень |
| [Deploy to DigitalOcean](.github/workflows/deploy-digitalocean.yml) | автоматично після delivery з `main`; вручну для rollback | release gates, перевірка підпису та rollout за digest |
| [Publish release](.github/workflows/release.yml) | вручну з `main` (`version`, необов'язкові `sha`, `title`, `notes`) | GitHub-реліз із тегом на коміті `main`, лише якщо його release checks успішні й тег ще не існує |
| [Configure DigitalOcean HTTPS](.github/workflows/configure-https.yml) | вручну з `main` | перевірка Caddy або ввімкнення довіреного HTTPS для публічного IP чи домену з відновленням попередніх налаштувань |

Job **Shipped dependency vulnerabilities** у CI — відповідник Trivy-гейту backend. Сканувати
образ тут марно: production-образ — це nginx зі зібраним бандлом, і сканер не бачить у ньому
npm-пакетів. Тому Trivy читає `package-lock.json`. devDependencies він за замовчуванням
пропускає, тож гейт стосується саме того, що потрапляє в браузер читача: `react`, `react-dom`,
`@sentry/browser` і їхніх рантайм-залежностей. Політика та сама, що в backend: CRITICAL і HIGH,
лише з опублікованим виправленням. На відміну від решти CI, цей job працює й за розкладом:
лок-файл, що не змінювався місяцями, стає вразливим у день публікації advisory. Блокувати мерж він
буде, лише якщо додати його до обов'язкових перевірок ruleset гілки `main`.

Вразливості в devDependencies гейт не зупиняє — їх мають ловити **Dependabot alerts** разом із
**Dependabot security updates** (Settings → Code security). Version updates, налаштовані в
`dependabot.yml`, оновлюють лише прямі залежності, тож транзитивна вразливість без alerts
лишається непоміченою.

Перед production-деплоєм фронту workflow читає digest поточного бекенду на сервері
й вимагає успішний E2E саме для цієї версії API та SHA коду всередині образу фронту.
Перевірка опублікованого API запускається паралельно з CI на `main`; її результат
можна повторно використати протягом 14 днів. Якщо потрібна інша пара або результат
прострочений, deploy запитує окремий запуск у цьому ж репозиторії та чекає його.
Для цього його короткоживучий `GITHUB_TOKEN` має `actions: write`; окремий PAT не потрібен.
Результати PR, fork, розкладу, іншого digest або попередньої спроби workflow не можуть
дозволити production-деплой. Невдалий результат потрібної пари блокує розгортання.

Під спільним серверним `flock` digest API звіряється ще раз: якщо бекенд змінився
під час CI, фронт не активується й deployment треба повторити для нової пари.
Ця перевірка захищає розгортання фронту; backend workflow працює у своєму репозиторії.
Докладніші правила наведені у [перевірці сумісності](docs/api-compatibility-gate.md).

SonarCloud потребує `SONAR_TOKEN`; job пропускається для запусків від `dependabot[bot]`.
Dependabot auto-merge вмикає рідний auto-merge GitHub лише для patch- і minor-оновлень
(за `update-type` з `dependabot/fetch-metadata`); major-оновлення лишаються відкритими для ручного рев'ю.
GitHub робить squash, коли пройдуть усі перевірки, які вимагає ruleset гілки `main`.
Потрібно: увімкнений **Allow auto-merge**, ruleset з обов'язковими перевірками і Dependabot secret
`DEPENDABOT_AUTOMERGE_TOKEN` (fine-grained PAT з `contents`, `pull-requests` і `workflows` на запис;
останнє потрібне для оновлень GitHub Actions).
Мерж від імені цього токена запускає звичайні push-workflows, тож публікація і deployment ідуть як після будь-якого мержа.

## DigitalOcean і Docker

Production працює через Docker Compose на спільному з backend Droplet `quiz-project-prod`:
Caddy приймає публічні запити, проксує `/api` до backend і віддає frontend через
непривілейований nginx. Публічний origin визначає `SITE_ADDRESS`.
HTTPS можна ввімкнути й без домену: Caddy 2.11+ отримує IP-сертифікат Let's Encrypt
профілю `shortlived` і автоматично поновлює його. Після звичайного frontend deploy
запустіть **Configure DigitalOcean HTTPS** спочатку з `mode=inspect`, потім із
`mode=enable`. Workflow узгоджує HTTPS origin і CORS backend; публічні порти 80/443
мають бути доступні. При переході на HTTPS потрібен повторний вхід.

Для власного домену (наприклад, `quizyourself.org`) створіть у DNS записи `A` для `@`
і `www` на IP droplet, потім запустіть той самий workflow з параметром `domain`:
спочатку `mode=inspect` (перевіряє DNS), потім `mode=enable`. Домен стає єдиним
origin застосунку, а `www` та IP переадресовуються на нього кодом 308. Деталі:
[deploy/digitalocean/README.md](deploy/digitalocean/README.md).

Production deploy автоматичний: після успішного Container delivery на `main`
**Deploy to DigitalOcean** перевіряє cosign-підпис, чекає (до 25 хвилин) на успішні CI,
SonarQube analysis і Full-stack E2E для того самого коміту та розгортає образ за digest.
Впала або пропущена перевірка блокує deploy. Якщо `main` уже пішов далі, старіший запуск
нічого не розгортає: новіший коміт розгорне себе сам.

Ручний запуск лишається для повторного deploy або rollback:

1. Відкрийте **Actions → Deploy to DigitalOcean → Run workflow**.
2. Оберіть `main`, `environment=production`; порожній `image_tag` означає
   опублікований `sha-<commit>` вибраної версії, або вкажіть старіший тег.
3. Якщо frontend залежить від нового API, спершу змерджіть backend
   і дочекайтеся його deploy, потім frontend.

У GitHub environment потрібні variable `DO_HOST` і secrets `DO_SSH_KEY`,
`DO_KNOWN_HOSTS`; необов'язкові `DO_SSH_USER` і `DO_SSH_PORT` типово дорівнюють
`deploy` і `22`. Push у `main` публікує образ і автоматично розгортає його в production.

Delivery публікує `ghcr.io/vitaliilatysh/quizproject-web:main` і `sha-<commit>`
для `linux/amd64` та `linux/arm64`. Розгортання перевіряє cosign-підпис
і CI для image revision та deployment checkout. При невдалому rollout скрипт
намагається відновити попередній release і перевіряє результат відновлення.
Для першого deployment попереднього release немає.
Після rollout workflow перевіряє `/healthz`, сторінку й API через `DO_PUBLIC_ORIGIN`.
Якщо до deploy продакшн був здоровий, а після нього ні, попередній образ автоматично
повертається (з повторною перевіркою підпису), а запуск лишається червоним.
Для production типовий origin — `https://quizyourself.org`; variable
`DO_PUBLIC_ORIGIN` перевизначає його. Для staging потрібно вказати власний origin.

Повні інструкції: [frontend deployment](deploy/digitalocean/README.md) і
[спільне налаштування сервера](https://github.com/vitaliilatysh/quizproject/blob/main/docs/digitalocean-deployment.md).

Локальна перевірка статичного контейнера:

~~~bash
docker build -t quizproject-web:local .
docker run --rm --read-only --tmpfs /tmp -p 127.0.0.1:8080:8080 quizproject-web:local
~~~

Статика та `/healthz` доступні на порту 8080. У Docker-образі CSP містить
`connect-src 'self'`, тому для API потрібен proxy зі спільним origin, як у
DigitalOcean Compose. Одна зміна адреси в runtime-конфігурації не дозволяє
запити до іншого origin: для такого розгортання потрібно узгодити
[CSP nginx](deploy/docker/nginx.conf) і CORS backend.

## Сесії та діагностика

Сесія прив'язана до нормалізованої адреси API. Зміна API або користувача скидає
попередні дані; запізнілі відповіді не відновлюють стару сесію.
Access/refresh token і чернетки зберігаються в `sessionStorage` у межах вкладки.
Старі записи без `apiUrl` потребують повторного входу.

Refresh ротує обидва токени; тимчасова мережева помилка спричиняє повтор, а явна
відмова backend повертає на вхід. Logout відкликає серверну сесію, зміна пароля
вимагає нового входу. Права перевіряє backend.

Повідомлення про помилку можуть містити код підтримки з `X-Correlation-ID`;
за ним відповідний запит знаходиться у структурованих логах API.
