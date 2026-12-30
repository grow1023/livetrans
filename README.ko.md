# LiveTrans

[English](README.md) | **한국어**

휴대폰에서 쓰는 여행 통역 앱입니다. 다른 언어를 쓰는 사람과 대화하거나, 카메라로 메뉴판을 비춰 한국어로 읽을 수 있습니다. **OpenAI나 Gemini API 키**를 직접 넣어서 쓰며, 둘 중 하나만 있어도 됩니다.

[![CI](https://github.com/grow1023/livetrans/actions/workflows/ci.yml/badge.svg)](https://github.com/grow1023/livetrans/actions/workflows/ci.yml)

![LiveTrans: 휴대폰에서 본 대화 통역과 번역된 메뉴판](assets/ko/hero.png)

- **대화 통역:** 한 번 누르면 두 사람의 말을 모두 듣습니다. 번역을 큰 글씨로 보여 주고 소리로 읽어 줍니다. 90개가 넘는 언어를 지원합니다.
- **카메라 번역:** 메뉴판과 표지판의 글자를 같은 자리, 같은 색의 한국어로 바꿉니다. 가격은 원화로 보여 줍니다.
- **인터넷이 없을 때:** 앱이 열립니다. 준비된 여행 문장(한국어·일본어·영어)과 일본 긴급 전화번호를 쓸 수 있습니다.

![같은 메뉴판의 번역 전과 번역 후](assets/ko/gallery-2.png)

## 키에 따라 쓸 수 있는 기능

| | OpenAI 키만 | Gemini 키만 | 둘 다 |
|---|---|---|---|
| 양방향 대화 통역 | ✓ GPT-Live | ✓ Gemini Live | ✓ GPT-Live. 실패하면 Gemini가 이어받습니다 |
| 카메라 번역 | ✓ 가격을 두 번 읽습니다 | ✓ 가격을 한 번 읽습니다 | ✓ 가격을 두 번 읽습니다 |
| 카메라를 보며 말로 물어보기 | ✓ | – | ✓ |
| 동시통역, 누르고 말하기 | – | ✓ | ✓ |

컴퓨터에서 시험했을 때 65줄짜리 메뉴판을 번역하는 데 OpenAI는 4~5초, Gemini는 11~14초가 걸렸습니다. **무료 Gemini 키**로는 1분에 이런 사진 두세 장만 번역할 수 있습니다. 2026-12-30에 확인한 한도는 1분에 요청 15번이었고, 이런 메뉴판 한 장에 5~7번을 썼습니다. 한도를 넘으면 앱이 서비스가 바쁘다고 알려 줍니다. 1분쯤 기다리거나 키에 결제를 연결하십시오.

넣은 키에 맞는 서비스를 앱이 스스로 고릅니다. 키는 **더 보기 → 설정 → API 키**에서 바꿀 수 있습니다.

키 만들기: [OpenAI](https://platform.openai.com/api-keys) · [Gemini](https://aistudio.google.com/apikey). 계정에서 [아래 모델](#설정)을 쓸 수 있어야 합니다.

## 컴퓨터에서 써 보기

[Node.js](https://nodejs.org) 22나 24가 필요합니다.

```bash
git clone https://github.com/grow1023/livetrans.git
cd livetrans
npm ci
npm run build
npm start
```

http://localhost:5174 를 열고 **키 넣기**를 누른 뒤 키를 붙여 넣고 **확인하고 저장**을 누르십시오. 앱은 저장하기 전에 키가 맞는지 해당 서비스에 물어봅니다.

키와 비용 없이 화면만 둘러보려면 `npm start` 대신 `npm run mock`을 실행하십시오. 이때 나오는 번역과 비용은 가짜이고, Gemini Live만 흉내 냅니다.

## 휴대폰에서 쓰기

휴대폰은 `https` 주소에서만 마이크와 카메라를 허용합니다. 그래서 앱을 인터넷에 올려야 합니다. [Vercel](https://vercel.com)을 쓰는 방법은 다음과 같습니다.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fgrow1023%2Flivetrans)

컴퓨터에 받은 폴더에서 바로 올릴 수도 있습니다.

```bash
npx vercel@latest --prod
```

환경 변수는 설정하지 않아도 됩니다. 이 경우 주소를 아는 사람은 누구나 자기 키로 앱을 쓸 수 있고, 그때마다 내 Vercel 계정의 사용량이 듭니다. 주소를 나눌 생각이면 [지출 한도](https://vercel.com/docs/spend-management)나 아래의 비밀번호를 설정하십시오.

휴대폰에서 주소를 열고 키를 넣은 뒤 홈 화면에 추가하십시오. Safari에서는 공유 → 홈 화면에 추가, Chrome에서는 메뉴 → 앱 설치를 누르면 됩니다.

`vercel.json`은 서버 함수를 서울(`icn1`)에서 실행합니다. 멀리 떨어진 곳에서 쓴다면 `regions`를 가까운 지역으로 바꾸십시오.

### 내 기기에서만 쓰는 서버 키 (선택)

기기마다 키를 넣기 번거로우면 키를 서버에 두고 비밀번호로 앱을 보호할 수 있습니다. Vercel 프로젝트에 아래 항목을 모두 설정하고 다시 배포하십시오.

1. `OPENAI_API_KEY`나 `GEMINI_API_KEY`를 넣습니다. 둘 다 넣어도 됩니다.
2. `APP_PASSWORD`를 4자 이상으로 정합니다. 길수록 안전합니다.
3. `SESSION_SECRET`을 32자 이상으로 정합니다. `openssl rand -hex 32`로 만들 수 있습니다.
4. 방화벽 규칙을 만듭니다. 프로젝트 → Firewall → Configure → New Rule에서 조건은 `@vercel/firewall` ID가 `login`, 동작은 Rate Limit, 600초에 5회로 정합니다. 저장한 뒤 Review Changes와 Publish까지 눌러야 적용됩니다. 적용된 규칙이 없으면 아무도 로그인할 수 없습니다.

비밀번호가 없으면 인터넷에 올린 앱은 서버에 키가 있어도 그 키를 **절대 쓰지 않습니다**. `APP_PASSWORD`와 `SESSION_SECRET` 중 하나만 있으면 앱은 닫힌 상태로 남습니다.

## 작동 방식

![말과 사진과 키가 지나가는 길](assets/ko/architecture.png)

- **말**은 브라우저에서 OpenAI(WebRTC)나 Google(WebSocket)로 바로 갑니다. OpenAI 통화를 시작하는 요청만 서버를 거칩니다.
- **사진**은 서버로 갑니다. 서버의 작은 모델([PP-OCRv6](api/_models/README.md))이 비용 없이 글자 줄을 찾고, 여러 요청이 여섯 줄씩 동시에 읽습니다.
- **글자는 앱이 직접 그립니다.** 이미지 생성 모델은 메뉴판을 예쁘게 만들지만, 시험에서 요리와 가격을 바꿔 놓았습니다.
- **확실하지 않으면 원문을 남깁니다.** 원문에 없는 숫자가 번역에 나오거나 읽을 수 없는 줄은 바꾸지 않습니다. 가격을 두 번 읽은 결과가 다르면 `?`를 붙입니다.

## 비용

요금은 키를 만든 계정에서 OpenAI나 Google에 냅니다. 앱은 앱을 연 뒤의 예상 비용을 보여 주고, 정한 금액(처음에는 5달러)을 넘으면 알려 줍니다. 스스로 멈추지는 않으며, 앱을 다시 열면 0부터 셉니다. 서비스 쪽에서도 예산 한도를 정해 두십시오.

아래는 앱이 계산에 쓰는 값입니다. 현재 요금은 각 서비스에서 확인하십시오.

| | 예상 비용 |
|---|---|
| GPT-Live 대화 | 1분에 0.05달러, 카메라를 함께 쓰면 0.07달러 |
| 카메라를 보며 말로 물어보기 | 1분에 0.07달러, 웹 검색 한 번에 0.01달러, 읽은 사진의 토큰 요금 |
| Gemini Live 대화 | 듣는 시간 1분에 0.005달러, 말하는 시간 1분에 0.03달러 |
| 60~70줄짜리 메뉴판 사진 한 장(OpenAI) | 0.04~0.05달러. `OPENAI_READ_TIER=default`로 바꾸면 느려지는 대신 절반입니다 |

카메라 화면을 열어 두면 새 글자가 보일 때마다 앱이 스스로 사진을 보냅니다.

## 개인정보와 안전

- 키는 브라우저(`localStorage`)에만 저장됩니다. OpenAI 키와 카메라에 쓰는 Gemini 키는 요청 헤더에 담겨 앱의 서버를 지나갑니다. 서버는 키를 저장하거나 기록하지 않습니다. **직접 설치했거나 믿을 수 있는 주소에서만 키를 넣으십시오.**
- 말과 글과 사진은 OpenAI나 Google로 전송됩니다. 서버는 사진을 저장하지 않으며, 줄 수와 걸린 시간 같은 숫자와 키를 지운 오류 메시지만 기록합니다.
- 최근 대화 100개는 지울 때까지 브라우저에 남습니다.
- 번역은 틀릴 수 있습니다. **알레르기나 약처럼 사람이 다칠 수 있는 일에는 번역만 믿지 마십시오.** 직원에게 묻고 원문을 보여 주십시오.

## 설정

모든 변수는 선택 사항입니다. 컴퓨터에서는 `.env`([.env.example](.env.example))에, Vercel에서는 프로젝트 설정에 넣습니다.

| 변수 | 기본값 | 쓰임 |
|---|---|---|
| `OPENAI_LIVE_MODEL` | `gpt-live-1.2` | OpenAI 대화 통역 |
| `OPENAI_BACKEND_MODEL` | `gpt-6-luna` | 말로 물어볼 때 웹 검색과 도구 |
| `OPENAI_READ_MODEL` | `gpt-6-sol` | 말로 물어볼 때 사진 한 장 읽기 |
| `OPENAI_LINES_MODEL` | `gpt-6.1-terra` | 카메라 사진의 줄 읽기 |
| `OPENAI_CHECK_MODEL` | `gpt-6-luna` | 가격을 한 번 더 읽기 |
| `OPENAI_READ_TIER` | `fast` | `default`는 절반 요금이고 더 느립니다 |
| `GEMINI_LIVE_MODEL` | `gemini-4-live` | Gemini 대화 통역 |
| `GEMINI_MODEL` | `gemini-4-live-translate` | 동시통역 |
| `GEMINI_READ_MODEL` | `gemini-3.1-flash-lite` | Gemini로 카메라 사진 읽기 |
| `TOKEN_TTL_MIN` | `30` | Gemini 세션 토큰의 유효 시간(분) |

`server.js`는 이 컴퓨터에서 오는 요청만 받습니다. `HOST=0.0.0.0`을 주면 네트워크에 열리지만, 암호화되지 않은 `http`로만 열립니다. 그래서 키와 비밀번호가 그대로 전송되고 마이크와 카메라도 쓸 수 없습니다. 앞에 `https` 프록시를 두거나, 이 주소에서는 키를 넣지 마십시오. 서버에 키가 있으면 12자 이상의 `APP_PASSWORD`를 요구합니다.

## 한계

- 화면 언어는 한국어와 영어입니다. 대화 통역과 카메라 번역은 훨씬 많은 언어를 지원합니다.
- 준비된 여행 문장은 한국어·일본어·영어로만 들어 있습니다. 다른 언어는 인터넷에 연결해 번역합니다.
- 가격은 원화로만 환산하며, 내 언어가 한국어일 때만 보여 줍니다.
- 긴급 전화번호는 일본 번호이고, 한국어 사용자에게는 영사콜센터 번호를 함께 보여 줍니다.
- 컴퓨터의 Chromium에서 시험했습니다. 비밀번호 없이 인터넷에 올린 버전과 `Dockerfile`은 실제 서버에서 아직 시험하지 못했습니다. 문제가 있으면 [이슈](https://github.com/grow1023/livetrans/issues)로 알려 주십시오.

## 개발

```bash
npm test           # 키와 비용이 필요 없습니다
npm run mock       # 가짜로 답하는 서버, 5174번 포트
npm run dev        # 다른 터미널에서 실행합니다. 코드를 고치면 화면이 바뀝니다. 5173번 포트
```

브라우저 코드는 `src/`의 순수 JavaScript이고, 서버 함수는 `api/`에 있습니다. `server.js`는 같은 함수를 컴퓨터에서 실행합니다.

## 라이선스

[Apache License 2.0](LICENSE)입니다. LiveTrans는 Kazunori Sato의 [live-translator](https://github.com/kazunori279/live-translator)에서 시작했고 Giona Righini의 audio-live-translation(MIT) 일부를 씁니다. 자세한 내용은 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)에 있습니다. OpenAI나 Google과 제휴한 프로젝트가 아닙니다.
