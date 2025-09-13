import "dotenv/config";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  FinancialTTMOutputShape,
  IncomeTTMOutputShape,
  BalanceTTMOutputShape,
  CashFlowTTMOutputShape,
} from "./schemas/financial.js";
import { fetch } from "undici";

// ====== ENV & Config ======
const API_HOST = process.env.API_HOST ?? "http://localhost:3000";
const BASE_PREFIX = process.env.BASE_PREFIX ?? "/mypick/snapFinancials";
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS ?? 60_000);
const RETRY_BASE_DELAY = Number(process.env.RETRY_BASE_DELAY ?? 800);
const RETRY_MAX = Number(process.env.RETRY_MAX ?? 3);

const ALLOWED_STATEMENTS = new Set([
  "Balance Sheet",
  "Cash Flow",
  "Net Income",
]);

function normalizeStatement(input: string): string {
  const raw = input.trim();
  const map: Record<string, string> = {
    Income: "Net Income",
    NetIncome: "Net Income",
    "Net income": "Net Income",
    income: "Net Income",
    "cash flow": "Cash Flow",
    Cashflow: "Cash Flow",
    CashFlow: "Cash Flow",
    Balance: "Balance Sheet",
    BalanceSheet: "Balance Sheet",
  };
  return map[raw] ?? map[raw.replace(/\s+/g, " ")] ?? raw;
}

function normalizeSymbol(input: string): string {
  const raw = input.trim().toUpperCase();
  const strip = (process.env.SYMBOL_STRIP_SUFFIXES ?? ".BK")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const suf of strip) {
    if (raw.endsWith(suf.toUpperCase())) return raw.slice(0, -suf.length);
  }
  return raw;
}

// ====== Summaries for text content ======
function fmt(n: any): string {
  if (typeof n !== "number" || !isFinite(n)) return "n/a";
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(n);
}

function summarizeCashFlowRow(row: any): string {
  return [
    `OperatingCashFlow: ${fmt(row?.OperatingCashFlow)}`,
    `InvestingCashFlow: ${fmt(row?.InvestingCashFlow)}`,
    `FinancingCashFlow: ${fmt(row?.FinancingCashFlow)}`,
    `CapitalExpenditures: ${fmt(row?.CapitalExpenditures)}`,
    `FreeCashFlow: ${fmt(row?.FreeCashFlow)}`,
    `NetCashFlow: ${fmt(row?.NetCashFlow)}`,
  ].join("\n");
}

function summarizeIncomeRow(row: any): string {
  return [
    `Revenue: ${fmt(row?.Revenue)}`,
    `GrossProfit: ${fmt(row?.GrossProfit)}`,
    `OperatingIncome: ${fmt(row?.OperatingIncome)}`,
    `NetIncome: ${fmt(row?.NetIncome)}`,
    `EBITDA: ${fmt(row?.EBITDA)}`,
    `EPSDiluted: ${fmt(row?.EPSDiluted)}`,
  ].join("\n");
}

function summarizeBalanceRow(row: any): string {
  return [
    `TotalAssets: ${fmt(row?.TotalAssets)}`,
    `TotalLiabilities: ${fmt(row?.TotalLiabilities)}`,
    `Shareholders'Equity: ${fmt(row?.["Shareholders'Equity"])}`,
    `Cash&Equivalents: ${fmt(row?.["Cash&Equivalents"])}`,
    `TotalDebt: ${fmt(row?.TotalDebt)}`,
    `NetCashDebt: ${fmt(row?.NetCashDebt)}`,
  ].join("\n");
}

// ====== Helpers ======
const cache = new Map<string, { ts: number; data: unknown }>();
const SEG_TTM = encodeURIComponent("TTM");

function sleep(ms: number) {
  return new Promise((res) => setTimeout(res, ms));
}

function buildUrl(symbolRaw: string, statementRaw: string) {
  const symbol = encodeURIComponent(symbolRaw.trim().toUpperCase());
  const statement = encodeURIComponent(statementRaw.trim());
  return `${API_HOST}${BASE_PREFIX}/${symbol}/${statement}/${SEG_TTM}`;
}

async function fetchWithRetry(
  url: string,
  maxRetries = RETRY_MAX
): Promise<unknown> {
  let delay = RETRY_BASE_DELAY;
  let lastErr: any;
  for (let i = 0; i < maxRetries; i++) {
    try {
      const res = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "mcp-setwatch/1.0",
        },
      });
      if ([429, 500, 502, 503, 504].includes(res.status)) {
        await sleep(delay);
        delay = Math.floor(delay * 1.7);
        continue;
      }
      if (!res.ok) {
        if (process.env.LOG_HTTP) {
          try {
            console.error(`[HTTP] ${res.status} ${url}`);
          } catch {}
        }
        throw new Error(`HTTP ${res.status}`);
      }
      return await res.json();
    } catch (e) {
      lastErr = e;
      await sleep(delay);
      delay = Math.floor(delay * 1.7);
    }
  }
  throw new Error(`Fetch failed after retries: ${lastErr}`);
}

async function getFinancialTTM(symbol: string, statement: string) {
  const sym = normalizeSymbol(symbol);
  const st = normalizeStatement(statement);
  const url = buildUrl(sym, st);

  // cache per URL
  const now = Date.now();
  const cached = cache.get(url);
  if (cached && now - cached.ts < CACHE_TTL_MS) {
    return {
      symbol: sym,
      statement: st,
      source: url,
      data: cached.data,
      cached: true,
    };
  }

  const data = await fetchWithRetry(url);
  cache.set(url, { ts: now, data });

  return {
    symbol: sym,
    statement: st,
    source: url,
    data,
  };
}

// ====== MCP Server ======
const server = new McpServer(
  { name: "setwatch-server", version: "1.1.0" },
  {
    instructions: [
      "Usage:",
      "- Tools return both structuredContent (JSON, source of truth) and a short text summary.",
      "- Use structuredContent for numeric reasoning; the text is a preview.",
      "Args:",
      "- symbol: e.g. PTT, AAPL (suffixes like .BK will be stripped).",
      "- statement (for get_financial_ttm): 'Balance Sheet' | 'Cash Flow' | 'Net Income'.",
      "- format (optional): 'both' | 'json' (default: 'both') → controls adding the text preview.",
      "Notes:",
      "- If you need exact numbers, read structuredContent.",
      "- The text preview summarizes structuredContent.data[0].",
    ].join("\n"),
  }
);

type ResultFormat = "both" | "json";

function resultFor(payload: any, format?: ResultFormat) {
  const effective: ResultFormat =
    format ?? (process.env.DEFAULT_RESULT_FORMAT as ResultFormat) ?? "both";
  const d: any = payload?.data;
  const res: any = { structuredContent: payload, content: [] as any[] };
  if (effective === "both" && Array.isArray(d) && d.length) {
    const latest = d[0];
    const text =
      payload.statement === "Cash Flow"
        ? `OK: Cash Flow ${payload.symbol}\nrows=${
            d.length
          }\n${summarizeCashFlowRow(latest)}`
        : payload.statement === "Balance Sheet"
        ? `OK: Balance Sheet ${payload.symbol}\nrows=${
            d.length
          }\n${summarizeBalanceRow(latest)}`
        : `OK: Net Income ${payload.symbol}\nrows=${
            d.length
          }\n${summarizeIncomeRow(latest)}`;
    res.content.push({ type: "text", text });
  }
  return res;
}

server.registerTool(
  "get_financial_ttm",
  {
    title: "Get Financial TTM",
    description:
      "ดึงข้อมูลการเงินช่วง TTM จาก snapFinancials (Balance Sheet, Cash Flow, Income)",
    inputSchema: {
      symbol: z.string().describe("เช่น PTT, AAPL"),
      statement: z
        .enum(["Balance Sheet", "Cash Flow", "Net Income"])
        .describe("ชนิดงบการเงิน"),
    },
    outputSchema: FinancialTTMOutputShape,
  } as any,
  async ({ symbol, statement }) => {
    if (typeof symbol !== "string" || !symbol.trim()) {
      throw new Error("symbol ต้องเป็น string และไม่ว่างเปล่า");
    }
    const st = normalizeStatement(String(statement));
    if (!ALLOWED_STATEMENTS.has(st)) {
      throw new Error(
        'statement ต้องเป็น "Balance Sheet" | "Cash Flow" | "Income"'
      );
    }

    const payload = await getFinancialTTM(symbol, st);
    const d: any = (payload as any).data;
    let text = `OK: ${payload.statement} ${payload.symbol}`;
    if (Array.isArray(d) && d.length) {
      const latest = d[0];
      const summary =
        payload.statement === "Cash Flow"
          ? summarizeCashFlowRow(latest)
          : payload.statement === "Balance Sheet"
          ? summarizeBalanceRow(latest)
          : summarizeIncomeRow(latest);
      text += `\nrows=${d.length}\n${summary}`;
    }
    return { content: [{ type: "text", text }], structuredContent: payload };
  }
);

server.registerTool(
  "get_balance_ttm",
  {
    title: "Get Balance TTM",
    description: "ดึง Balance Sheet (TTM) ใส่ symbol อย่างเดียว",
    inputSchema: { symbol: z.string().describe("เช่น PTT, AAPL") },
    outputSchema: BalanceTTMOutputShape,
  } as any,
  async ({ symbol }) => {
    const payload = await getFinancialTTM(symbol, "Balance Sheet");
    const d: any = (payload as any).data;
    let text = `OK: Balance Sheet ${payload.symbol}`;
    if (Array.isArray(d) && d.length)
      text += `\nrows=${d.length}\n${summarizeBalanceRow(d[0])}`;
    return { content: [{ type: "text", text }], structuredContent: payload };
  }
);

server.registerTool(
  "get_cashflow_ttm",
  {
    title: "Get Cash Flow TTM",
    description:
      "ดึงกระแสเงินสด (Cash Flow) แบบ TTM จะออกมาเป็น List ย้อนหลังใน Structured Content: ของ symbol ที่ระบุ" +
      "\n - ใช้ structuredContent.data[0] เพื่ออ่าน OperatingCashFlow, InvestingCashFlow, FinancingCashFlow, CapitalExpenditures, FreeCashFlow, NetCashFlow\n" +
      "structuredContent (JSON) คือแหล่งความจริงของตัวเลข ส่วนข้อความเป็นสรุปอ่านเร็ว",
    inputSchema: { symbol: z.string().describe("เช่น PTT, AAPL") },
    outputSchema: CashFlowTTMOutputShape,
  } as any,
  async ({ symbol }) => {
    const payload = await getFinancialTTM(symbol, "Cash Flow");
    const d: any = (payload as any).data;
    let text = `OK: Cash Flow ${payload.symbol}`;
    if (Array.isArray(d) && d.length)
      text += `\nrows=${d.length}\n${summarizeCashFlowRow(d[0])}`;
    return { content: [{ type: "text", text }], structuredContent: payload };
  }
);

server.registerTool(
  "get_income_ttm",
  {
    title: "Get Net Income TTM",
    description: "ดึง Net Income (TTM) ใส่ symbol อย่างเดียว",
    inputSchema: { symbol: z.string().describe("เช่น PTT, AAPL") },
    outputSchema: IncomeTTMOutputShape,
  } as any,
  async ({ symbol }) => {
    const payload = await getFinancialTTM(symbol, "Net Income");
    const d: any = (payload as any).data;
    let text = `OK: Net Income ${payload.symbol}`;
    if (Array.isArray(d) && d.length)
      text += `\nrows=${d.length}\n${summarizeIncomeRow(d[0])}`;
    return { content: [{ type: "text", text }], structuredContent: payload };
  }
);

// transport via stdio
const transport = new StdioServerTransport();
await server.connect(transport);
