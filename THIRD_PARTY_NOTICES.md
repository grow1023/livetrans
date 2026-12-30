# Third-party notices

LiveTrans is licensed under the Apache License 2.0 ([LICENSE](LICENSE)). It is a modified work and contains or was built from the projects below. It is not affiliated with or endorsed by any of them, nor by OpenAI or Google.

## live-translator

- Source: https://github.com/kazunori279/live-translator by Kazunori Sato
- License: Apache-2.0, Copyright 2025 Google LLC
- Used for: the first version of the interface, the conversation and live modes, the glossary, the caption window, and the prompts for Gemini Live.
- Changes: the Python server was replaced with a browser client and small Node functions. The GPT-Live interpreter, the camera translation and the key handling are new. Files that still hold lines of the original say so at the top: `index.html`, `caption.html`, `src/style.css`, `src/caption-layout.mjs`, `src/glossary.js`, `src/languages.js` and `src/engine/protocol.js`. All of them were changed.

## audio-live-translation

- Source: https://github.com/sacconazzo/audio-live-translation by Giona Righini. The repository was no longer public on 2026-12-30. Its README and package.json declared the MIT license. The copyright line of its license file is not available to us, so the author is named here.
- Used for: parts of the audio capture (`public/pcm-worklet.js`), the audio player, the Gemini Live connection with its change to a new connection during silence, the session tokens, the cost estimate and the mock server. All were changed.

> MIT License
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## PP-OCRv6 small (text detection model)

- File: `api/_models/pp-ocrv6-small-det.onnx`, unchanged. Details: [api/_models/README.md](api/_models/README.md)
- License: Apache-2.0, Copyright PaddlePaddle Authors

## Exchange rates

[Rates By Exchange Rate API](https://www.exchangerate-api.com), and Frankfurter with data of the European Central Bank when the first one does not answer.

## npm packages

BudouX (Apache-2.0), flag-icons (MIT), jsfeat (MIT), onnxruntime-node (MIT), sharp (Apache-2.0) and @vercel/firewall (Apache-2.0) are installed from npm with their own licenses.
