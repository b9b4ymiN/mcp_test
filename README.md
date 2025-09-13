# MCP Setwatch Server

A minimal Model Context Protocol (MCP) server that exposes Trailing-Twelve-Months (TTM) financial statements over stdio. It�s designed to work well with MCP Inspector and Claude Desktop, returning both machine-readable JSON (structuredContent) and a short human-readable text summary.

## Features

- Financial statements (TTM): Balance Sheet, Cash Flow, Net Income
- Fast stdio transport using the official MCP TypeScript SDK
- Caching + retry with exponential backoff
- Normalization: maps �Income� ? �Net Income�, trims market suffixes (e.g. .BK)
- Dual output: structuredContent (JSON) + text preview (for clients that only render text)
- Zod schemas for inputs/outputs (type-safe, validated)

## Requirements

- Node.js = 18
- npm (or any Node package manager)

## Install & Run

```bash
npm install

# Dev (TypeScript, no build)
npm run dev

# Build to dist/
npm run build

# Run built server
npm start
```

## Environment

The server reads configuration from process env (and .env when present):

- API_HOST: base host for the upstream API  
- BASE_PREFIX: base path (e.g. /mypick/snapFinancials)
- CACHE_TTL_MS: in-memory cache TTL per URL (default: 60000)
- RETRY_BASE_DELAY: ms for retry backoff start (default: 800)
- RETRY_MAX: maximum retries (default: 3)
- SYMBOL_STRIP_SUFFIXES: comma-separated suffixes to strip from symbols (default: .BK)
- DEFAULT_RESULT_FORMAT: both | json (default: both)
- LOG_HTTP: set to 1 to log non-OK HTTP statuses during fetch

## MCP Tools

All tools return both:
- structuredContent: JSON payload (source of truth)
- content: a short text summary with the latest row�s key figures (for clients that only render text)

Latest row is at structuredContent.data[0]. Numbers in JSON are unformatted (number type), while text is formatted for readability.

### 1) get_financial_ttm
- Args:
  - symbol: string (e.g. PTT, AAPL)
  - statement: "Balance Sheet" | "Cash Flow" | "Net Income" ("Income" is normalized to "Net Income")
  - format (optional): "both" | "json" (default: both)
- Returns: { symbol, statement, source, data: Row[], cached? }

### 2) get_balance_ttm
- Args:
  - symbol: string
  - format (optional): "both" | "json"
- Returns: Balance Sheet TTM

### 3) get_cashflow_ttm
- Args:
  - symbol: string
  - format (optional): "both" | "json"
- Returns: Cash Flow TTM

### 4) get_income_ttm
- Args:
  - symbol: string
  - format (optional): "both" | "json"
- Returns: Net Income (Income Statement) TTM

## MCP Inspector (recommended for testing)

- Transport Type: STDIO
- Option A (dev):
  - Command: `tsx` (or `./node_modules/.bin/tsx.cmd` on Windows)
  - Arguments: `src/server.ts`
  - Working Directory: your project root
- Option B (built):
  - Command: `node`
  - Arguments: `dist/server.js`
  - Working Directory: your project root
- After Connect ? Tools ? List Tools ? pick a tool and run with JSON args (e.g. `{ "symbol": "AAPL" }`).

## Claude Desktop

Add an entry to your Claude config (Windows path shown; adjust to your OS):

```json
{
  "mcpServers": {
    "setwatch": {
      "command": "node",
      "args": ["C:/Programing/MCP/mcp-setwatch/dist/server.js"],
      "env": {
        "API_HOST": "https://localhost:300",
        "BASE_PREFIX": "/mypick/snapFinancials",
        "CACHE_TTL_MS": "60000",
        "RETRY_BASE_DELAY": "800",
        "RETRY_MAX": "3",
        "DEFAULT_RESULT_FORMAT": "both",
        "SYMBOL_STRIP_SUFFIXES": ".BK"
      }
    }
  }
}
```

Ask Claude to call a tool, for example: �get_cashflow_ttm for AAPL�. Claude will see a text summary and can still rely on structuredContent for exact numbers.

## Behavior & Conventions

- Normalization: the server maps common variants automatically, e.g. "Income" ? "Net Income", trims market suffixes (configurable).
- Caching: per-URL in memory for CACHE_TTL_MS.
- Retries: for 429/500/502/503/504 with exponential backoff; enable LOG_HTTP=1 to log errors.
- Source of truth: structuredContent (JSON). Text is a preview for clients that don�t render JSON.

## Troubleshooting

- HTTP 500 from upstream: try another symbol/statement or retry later; enable LOG_HTTP=1 to log failing URLs.
- No output in some clients: ensure you�re looking at the text summary; structuredContent is always attached for programmatic use.
- Node version: use Node = 18.

## Notes

- The server includes high-level server instructions to guide clients to prefer structuredContent for numeric reasoning.
- You can globally switch the default output format via DEFAULT_RESULT_FORMAT (both/json), or extend tools to accept a per-call `format` argument.
