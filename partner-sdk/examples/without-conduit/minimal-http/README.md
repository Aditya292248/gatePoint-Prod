# Minimal HTTP script (without Conduit)

This folder shows the bare minimum required to make an outbound HTTP request
using the native `fetch` implementation in Node.js. It is intended as the
starting point before integrating Conduit – run it as-is, then point the
integration CLI at the folder to migrate the calls to Conduit's gateway.

## Usage

```bash
npm run ts-node -- ./examples/without-conduit/minimal-http/run.ts
```

The script prints the status code returned by `https://example.org`.
