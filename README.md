# LiveTrans

**English** | [한국어](README.ko.md)

A travel interpreter for your phone. Talk to someone in another language, or point the camera at a menu and read it in your own language. You bring your own **OpenAI or Gemini API key**. One of the two is enough.

[![CI](https://github.com/grow1023/livetrans/actions/workflows/ci.yml/badge.svg)](https://github.com/grow1023/livetrans/actions/workflows/ci.yml)

![LiveTrans: a conversation and a translated menu on a phone](assets/hero.png)

- **Conversation:** one tap listens to both people. Each sentence appears in large letters and is spoken aloud, in more than 90 languages.
- **Camera:** the letters on a menu or a sign change into your language, in the same place and color. Korean users also see prices in won.
- **Without a network:** the app opens. The ready-made travel phrases (Korean, Japanese and English) and the emergency numbers for Japan work.

![The same menu before and after the translation](assets/gallery-2.png)

## What each key can do

| | OpenAI key only | Gemini key only | Both |
|---|---|---|---|
| Two-way conversation | ✓ GPT-Live | ✓ Gemini Live | ✓ GPT-Live, and Gemini takes over when it fails |
| Camera translation | ✓ prices are read twice | ✓ prices are read once | ✓ prices are read twice |
| Asking aloud about the camera view | ✓ | – | ✓ |
| Live mode, hold to talk | – | ✓ | ✓ |

With a menu of 65 lines the translation took 4 to 5 seconds with OpenAI and 11 to 14 seconds with Gemini in our tests on a computer. A **free Gemini key** allows only two or three such photos a minute (15 requests on 2026-12-30, and each photo took 5 to 7). After that the app says that the service is busy. Wait a minute, or turn on billing for the key.

The app picks the right service for the key you enter. You can change it later under **More → Settings → API keys**.

Get a key: [OpenAI](https://platform.openai.com/api-keys) · [Gemini](https://aistudio.google.com/apikey). Your account needs access to the models listed [below](#settings).

## Try it on your computer

You need [Node.js](https://nodejs.org) 22 or 24.

```bash
git clone https://github.com/grow1023/livetrans.git
cd livetrans
npm ci
npm run build
npm start
```

Open http://localhost:5174, tap **Add a key**, paste your key, and tap **Check and save**. The app asks the service whether the key is right before it saves it.

To look around without a key or any cost, run `npm run mock` instead of `npm start`. The answers and the costs on the screen are then made up, and only Gemini Live is imitated.

## Use it on your phone

Phones allow the microphone and the camera only on an `https` address, so put the app on a host. With [Vercel](https://vercel.com):

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fgrow1023%2Flivetrans)

Or from the folder on your computer:

```bash
npx vercel@latest --prod
```

You do not have to set any variable. Anybody who knows the address can then use the app with an own key, and that uses the quota of your Vercel account. Set a [spending limit](https://vercel.com/docs/spend-management) or the password below if you share it.

Open the address on your phone, enter your key, and add the app to the home screen (Safari: Share → Add to Home Screen, Chrome: menu → Install app).

`vercel.json` runs the server functions in Seoul (`icn1`). If you live far from there, change `regions` to one near you.

### One key for your own devices (optional)

If you do not want to type the key on each device, keep the keys on the server and protect the app with a password. Set all of these in the Vercel project, then deploy again:

1. `OPENAI_API_KEY` or `GEMINI_API_KEY`, or both.
2. `APP_PASSWORD`: 4 characters or more. A longer one is safer.
3. `SESSION_SECRET`: 32 characters or more, for example from `openssl rand -hex 32`.
4. A firewall rule. Project → Firewall → Configure → New Rule: condition `@vercel/firewall` ID equals `login`, action Rate Limit, 5 requests in 600 seconds. Save it, then press Review Changes and Publish. Without a published rule nobody can log in.

Without a password the hosted app **never** uses the keys of the server, even when they are set. With only one of `APP_PASSWORD` and `SESSION_SECRET` it stays closed.

## How it works

![The way of speech, photos and keys](assets/architecture.png)

- **Speech** goes from the browser straight to OpenAI (WebRTC) or Google (WebSocket). Only the start of an OpenAI call passes through your server.
- **Photos** go to your server. A small model ([PP-OCRv6](api/_models/README.md)) finds the lines there at no cost, and then several calls read six lines each at the same time.
- **Letters are drawn by the app**, not by an image model. An image model makes a pretty menu, but it changed dishes and prices in our tests.
- **When in doubt the original stays.** A number that is not in the original, or a line that cannot be read, is not replaced. When two readings of a price do not agree, the price gets a `?`.

## Costs

The account of your key pays OpenAI or Google. The app shows an estimate since you opened it and warns you when it passes an amount that you choose (5 dollars at first). It does not stop by itself, and it starts at 0 again each time you open the app. Set a budget limit at the provider too.

These are the numbers that the app calculates with. Check the current prices of the provider.

| | Estimate |
|---|---|
| GPT-Live conversation | $0.05 a minute, $0.07 with the camera |
| Asking aloud about the camera view | the $0.07 a minute, $0.01 for each web search, and the tokens of each photo it reads |
| Gemini Live conversation | $0.005 a minute of listening, $0.03 a minute of speaking |
| One photo of a menu with 60 to 70 lines (OpenAI) | $0.04 to $0.05. Half of that with `OPENAI_READ_TIER=default`, which is slower |

With the camera view open, the app takes photos by itself whenever it sees new text.

## Privacy and safety

- Your key is stored only in your browser (`localStorage`). The OpenAI key, and the Gemini key for the camera, pass through the server of the app in a request header. The server does not store or log them. **Enter a key only on an address that you set up yourself or trust.**
- Speech, text and photos go to OpenAI or Google. The server does not store photos and logs only numbers such as the count of lines and the time, and error messages with the keys removed.
- The last 100 turns of the conversation are kept in your browser until you delete them.
- A translation can be wrong. **Do not rely on it for allergies, medicine or anything that can hurt someone.** Ask a person and show the original text.

## Settings

All variables are optional. For the local server put them in `.env` ([.env.example](.env.example)), for Vercel in the project settings.

| Variable | Default | |
|---|---|---|
| `OPENAI_LIVE_MODEL` | `gpt-live-1.2` | conversation with OpenAI |
| `OPENAI_BACKEND_MODEL` | `gpt-6-luna` | web search and tools while you ask aloud |
| `OPENAI_READ_MODEL` | `gpt-6-sol` | reads one photo when you ask aloud |
| `OPENAI_LINES_MODEL` | `gpt-6.1-terra` | reads the lines of a camera photo |
| `OPENAI_CHECK_MODEL` | `gpt-6-luna` | reads the prices a second time |
| `OPENAI_READ_TIER` | `fast` | `default` costs half and takes longer |
| `GEMINI_LIVE_MODEL` | `gemini-4-live` | conversation with Gemini |
| `GEMINI_MODEL` | `gemini-4-live-translate` | live mode |
| `GEMINI_READ_MODEL` | `gemini-3.1-flash-lite` | camera photo with Gemini |
| `TOKEN_TTL_MIN` | `30` | minutes that a session token of Gemini is valid |

`server.js` listens only on this computer. `HOST=0.0.0.0` opens it to the network, but only with plain `http`: keys and passwords travel unencrypted, and the microphone and the camera do not work. Put an `https` proxy in front of it, or do not enter a key there. If the server has keys, it then demands an `APP_PASSWORD` of 12 characters or more.

## Limits

- The interface is in Korean and English. The conversation and the camera know many more languages.
- The ready-made phrases exist in Korean, Japanese and English. For other languages the app translates them online.
- Prices are converted only to Korean won, and only when your language is Korean.
- The emergency numbers are for Japan, with a Korean consular number for Korean speakers.
- Tested in Chromium on a computer. The hosted version without a password and the `Dockerfile` have not been tried on a real host yet. Please open an [issue](https://github.com/grow1023/livetrans/issues) if something does not work.

## Development

```bash
npm test           # needs no key and costs nothing
npm run mock       # server with made-up answers, port 5174
npm run dev        # in a second terminal: reloads while you change the code, port 5173
```

The browser code is plain JavaScript in `src/`, the server functions are in `api/`, and `server.js` runs the same functions on a computer.

## License

[Apache License 2.0](LICENSE). LiveTrans started from [live-translator](https://github.com/kazunori279/live-translator) by Kazunori Sato and uses parts of audio-live-translation by Giona Righini (MIT). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Not affiliated with OpenAI or Google.
