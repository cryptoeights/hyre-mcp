#!/usr/bin/env node
/**
 * HYRE Agent MCP Server
 *
 * Exposes HYRE DeFi intelligence endpoints as MCP tools.
 * AI agents (Claude Desktop, Cursor, OpenHuman, etc.) can call these tools
 * and pay via x402 (Solana USDC) automatically.
 *
 * Usage (after `npm i -g hyre-mcp` or via npx):
 *   SVM_PRIVATE_KEY=<base58-key> npx hyre-mcp
 *
 * Or add to an MCP client config:
 *   {
 *     "mcpServers": {
 *       "hyre": {
 *         "command": "npx",
 *         "args": ["-y", "hyre-mcp"],
 *         "env": { "SVM_PRIVATE_KEY": "<your-base58-solana-private-key>" }
 *       }
 *     }
 *   }
 *
 * SVM_PRIVATE_KEY is optional: without it the tools return the 402 payment
 * requirements (useful for discovery); with a funded wallet they pay and
 * return live data.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

// ─── Constants ──────────────────────────────────────────────────────────────
const HYRE_API = process.env.HYRE_API_URL || 'https://mpp.hyreagent.fun';

type FetchLike = typeof fetch;
type HttpMethod = 'GET' | 'POST';

// ─── x402 Payment Client ───────────────────────────────────────────────────
async function createPaymentFetch(): Promise<FetchLike> {
  const svmKey = process.env.SVM_PRIVATE_KEY;
  if (!svmKey) {
    console.error('[HYRE MCP] Warning: SVM_PRIVATE_KEY not set. Tools will return 402 payment requirements without paying.');
    return fetch; // plain fetch — will get 402 responses
  }
  try {
    const { x402Client, wrapFetchWithPayment } = await import('@x402/fetch');
    const { registerExactSvmScheme } = await import('@x402/svm/exact/client');
    const { toClientSvmSigner } = await import('@x402/svm');
    const { createKeyPairSignerFromBytes } = await import('@solana/kit');
    const { base58 } = await import('@scure/base');
    const keypair = await createKeyPairSignerFromBytes(base58.decode(svmKey));
    const signer = toClientSvmSigner(keypair);
    const client = new x402Client();
    registerExactSvmScheme(client, { signer });
    return wrapFetchWithPayment(fetch, client);
  } catch (err) {
    console.error('[HYRE MCP] Failed to initialize x402 client:', (err as Error).message);
    console.error('[HYRE MCP] Falling back to plain fetch (will get 402 responses)');
    return fetch;
  }
}

async function callHyre(
  paymentFetch: FetchLike,
  method: HttpMethod,
  path: string,
  body?: unknown,
): Promise<string> {
  try {
    const url = `${HYRE_API}${path}`;
    const opts: RequestInit = {
      method,
      headers: { 'Content-Type': 'application/json' },
    };
    if (body) opts.body = JSON.stringify(body);
    const res = await paymentFetch(url, opts);
    const data = await res.json();
    if (res.status === 402) {
      return JSON.stringify({
        error: 'Payment required',
        status: 402,
        hint: 'Set SVM_PRIVATE_KEY env var with a funded Solana wallet (needs USDC + SOL for gas)',
        requirements: data,
      }, null, 2);
    }
    return JSON.stringify(data, null, 2);
  } catch (err) {
    return JSON.stringify({ error: (err as Error).message });
  }
}

// ─── MCP Server ─────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  const paymentFetch = await createPaymentFetch();
  const server = new McpServer({
    name: 'HYRE Agent',
    version: '2.0.0',
  });

  // ── Trenchers ───────────────────────────────────────────────────────────
  server.tool('hyre-new-tokens', 'Get real-time PumpFun token launches with AI snipe signal ($0.008)', {}, async () => ({
    content: [{ type: 'text', text: await callHyre(paymentFetch, 'GET', '/trenches/new-tokens') }],
  }));
  server.tool('hyre-token-verdict', 'Full AI verdict on a token — holders, snipers, bonding curve, risk assessment ($0.015)', { mint: z.string().describe('Solana token mint address') }, async ({ mint }) => ({
    content: [{ type: 'text', text: await callHyre(paymentFetch, 'GET', `/trenches/token/${mint}/verdict`) }],
  }));
  server.tool('hyre-graduating', 'Tokens near bonding curve graduation (>70% progress) with urgency signal ($0.003)', {}, async () => ({
    content: [{ type: 'text', text: await callHyre(paymentFetch, 'GET', '/trenches/graduating') }],
  }));
  server.tool('hyre-bonding-curve', 'Bonding curve progress for a PumpFun token ($0.001)', { mint: z.string().describe('Token mint address'), curve_key: z.string().optional().describe('Bonding curve account address') }, async ({ mint, curve_key }) => ({
    content: [{ type: 'text', text: await callHyre(paymentFetch, 'GET', `/trenches/curve/${mint}${curve_key ? `?curve_key=${curve_key}` : ''}`) }],
  }));
  server.tool('hyre-token-snipers', 'Detect wallets that bought in the first few blocks — sniper analysis ($0.004)', { mint: z.string().describe('Token mint address') }, async ({ mint }) => ({
    content: [{ type: 'text', text: await callHyre(paymentFetch, 'GET', `/trenches/token/${mint}/snipers`) }],
  }));

  // ── Traders ─────────────────────────────────────────────────────────────
  server.tool('hyre-wallet-pnl', 'Wallet PnL — realized + unrealized, portfolio value, holdings ($0.005)', { address: z.string().describe('Solana wallet address') }, async ({ address }) => ({
    content: [{ type: 'text', text: await callHyre(paymentFetch, 'GET', `/traders/wallet/${address}/pnl`) }],
  }));
  server.tool('hyre-wallet-intel', 'Full 30-day wallet intelligence — trading patterns, success rate, archetype ($0.012)', { address: z.string().describe('Solana wallet address') }, async ({ address }) => ({
    content: [{ type: 'text', text: await callHyre(paymentFetch, 'GET', `/traders/wallet/${address}/intel`) }],
  }));
  server.tool('hyre-whales', 'Whale holders for a token — top holders with % of supply ($0.003)', { mint: z.string().describe('Token mint address') }, async ({ mint }) => ({
    content: [{ type: 'text', text: await callHyre(paymentFetch, 'GET', `/traders/token/${mint}/whales`) }],
  }));

  // ── LPs ─────────────────────────────────────────────────────────────────
  server.tool('hyre-pools', 'Meteora DLMM pool list with APR, TVL, volume ($0.001)', {
    sort: z.enum(['apr', 'volume', 'tvl']).optional().describe('Sort by'),
    limit: z.number().optional().describe('Max results'),
    token: z.string().optional().describe('Filter by token mint'),
  }, async ({ sort, limit, token }) => {
    const params = new URLSearchParams();
    if (sort) params.set('sort', sort);
    if (limit) params.set('limit', String(limit));
    if (token) params.set('token', token);
    const qs = params.toString() ? `?${params}` : '';
    return { content: [{ type: 'text', text: await callHyre(paymentFetch, 'GET', `/lp/meteora/pools${qs}`) }] };
  });
  server.tool('hyre-pool-recommend', 'AI pool recommendation for a token pair — best pool + strategy ($0.008)', {
    base: z.string().optional().default('SOL').describe('Base token'),
    quote: z.string().optional().default('USDC').describe('Quote token'),
    strategy: z.enum(['spot', 'curve', 'bidask']).optional().describe('LP strategy'),
    risk: z.enum(['low', 'mid', 'high']).optional().describe('Risk tolerance'),
  }, async ({ base, quote, strategy, risk }) => {
    const params = new URLSearchParams({ base, quote });
    if (strategy) params.set('strategy', strategy);
    if (risk) params.set('risk', risk);
    return { content: [{ type: 'text', text: await callHyre(paymentFetch, 'GET', `/lp/meteora/pools/recommend?${params}`) }] };
  });

  // ── DeFi ────────────────────────────────────────────────────────────────
  server.tool('hyre-tvl', 'Total Value Locked across chains with trend narrative ($0.001)', {
    chain: z.string().optional().default('all').describe('Chain filter (solana, ethereum, all)'),
    limit: z.number().optional().describe('Max results'),
  }, async ({ chain, limit }) => {
    const params = new URLSearchParams({ chain });
    if (limit) params.set('limit', String(limit));
    return { content: [{ type: 'text', text: await callHyre(paymentFetch, 'GET', `/defi/tvl?${params}`) }] };
  });
  server.tool('hyre-yields', 'Top yield pools multi-chain sorted by APY ($0.002)', {
    chain: z.string().optional().default('all').describe('Chain filter'),
    stablecoin: z.boolean().optional().describe('Filter stablecoins only'),
    min_apy: z.number().optional().describe('Minimum APY %'),
    limit: z.number().optional().describe('Max results'),
  }, async ({ chain, stablecoin, min_apy, limit }) => {
    const params = new URLSearchParams({ chain });
    if (stablecoin) params.set('stablecoin', 'true');
    if (min_apy) params.set('min_apy', String(min_apy));
    if (limit) params.set('limit', String(limit));
    return { content: [{ type: 'text', text: await callHyre(paymentFetch, 'GET', `/defi/yields?${params}`) }] };
  });

  // ── Meta ────────────────────────────────────────────────────────────────
  server.tool('hyre-ask', 'Ask any DeFi question in natural language — AI orchestrates multiple data sources ($0.025)', { query: z.string().describe('Your DeFi question') }, async ({ query }) => ({
    content: [{ type: 'text', text: await callHyre(paymentFetch, 'POST', '/ask', { query }) }],
  }));

  // ── Connect ─────────────────────────────────────────────────────────────
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[HYRE MCP] Fatal:', err);
  process.exit(1);
});
