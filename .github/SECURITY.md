# Security

Please report a security problem in private: [open a draft advisory](https://github.com/grow1023/livetrans/security/advisories/new). Do not put it in a public issue, and never send your API key.

Problems that matter most here:

- a way to spend or read a key that is set on a server
- a way to get past the login (`api/_auth.js`)
- a place where a key of a visitor is stored or logged

If one of your keys may have leaked, delete it at [OpenAI](https://platform.openai.com/api-keys) or [Google](https://aistudio.google.com/apikey) first.
