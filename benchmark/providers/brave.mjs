// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { ProviderRequestError, bounded, isNetworkError, limits, metadata, record, resultsArray, sourceUrl,
  strings, text } from './shared.mjs';
import portable from '../freshsearch-confirmed-clock.cjs';
import { readJsonResponse } from '../input-limits.cjs';

export const providerId = 'brave';
export const physicalRetries = 0;

// FCD (known-item URL retrieval) uses Web Search. EF uses Web Search with rich data enrichments:
// when Brave returns a rich hint (stocks via FMP, weather via OpenWeatherMap, ...), one follow-up
// GET to /web/rich fetches that vertical's data, which carries a live as-of time.
const webEndpoint = 'https://api.search.brave.com/res/v1/web/search';
const richEndpoint = 'https://api.search.brave.com/res/v1/web/rich';
const keyEnv = 'BRAVE_API_KEY';
const timeoutMs = 30000;

// Brave wraps matched query terms in <strong>; remove only that markup so evidence stays verbatim text.
const plain = value => value.replace(/<\/?strong>/giu, '');

function apiKey() {
  const key = process.env[keyEnv];
  if (typeof key !== 'string' || !key.trim()) throw new Error(`Set ${keyEnv}`);
  return key;
}

const searchUrl = (query, settings) => {
  const url = new URL(webEndpoint);
  url.searchParams.set('q', query);
  for (const [name, value] of Object.entries(settings)) url.searchParams.set(name, String(value));
  return url;
};

const transportFailure = cause =>
  new ProviderRequestError(`${providerId} request failed`, 'provider-transport-failed', { cause });

// Brave's APIs are GET-only. Mirrors shared.request: no retry, redirect:error, cache bypass, and one
// timeout covering every dispatch (EF: search plus at most one rich follow-up) and body reads.
async function withRequestTimeout(signal, run) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException(
    `${providerId} request timed out`, 'TimeoutError',
  )), timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    const get = async (url, read) => {
      let response;
      try {
        response = await fetch(url, {
          method: 'GET', redirect: 'error', cache: 'no-store', signal: requestSignal,
          // Brave validates Cache-Control and accepts only 'no-cache' (HTTP 422 for 'no-store').
          headers: { Accept: 'application/json', 'Cache-Control': 'no-cache', 'X-Subscription-Token': apiKey() },
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        if (controller.signal.aborted || error instanceof TypeError) throw transportFailure(error);
        throw error;
      }
      if (!response.ok) throw new ProviderRequestError(`${providerId} returned HTTP ${response.status}`,
        `http-${response.status}`);
      try {
        return await read(response);
      } catch (error) {
        if (signal?.aborted) throw error;
        if (controller.signal.aborted || isNetworkError(error)) throw transportFailure(error);
        throw error;
      }
    };
    const result = await run(get);
    signal?.throwIfAborted();
    if (controller.signal.aborted) throw transportFailure(controller.signal.reason);
    return result;
  } finally {
    clearTimeout(timer);
  }
}

async function start(input, settings) {
  input.signal?.throwIfAborted();
  apiKey();
  if (input.onDiagnostics) await input.onDiagnostics({
    version: 'freshsearch-provider-diagnostics-v1', providerId, endpoint: webEndpoint, method: 'GET',
    physicalRetries: 0, redirect: 'error', timeoutMs, settings,
  });
  input.signal?.throwIfAborted();
}

// Only organic web results are evidence. A successful query with no web hits omits `web`; that is a miss.
function webResults(data) {
  record(data, 'Provider response');
  if (data.error != null || data.errors != null) throw new Error('Provider returned an error payload');
  if (data.type !== 'search') throw new Error('Brave returned a non-search payload');
  return data.web == null ? [] : resultsArray(record(data.web, 'Brave web'));
}

function page(value) {
  const item = record(value, 'Brave result');
  const snippets = [text(item.description, 'Brave description'),
    ...strings(item.extra_snippets, 'Brave extra_snippets')].map(plain).filter(Boolean);
  const pageAge = item.page_age == null ? null : text(item.page_age, 'Brave page_age');
  return { item, url: item.url, title: plain(text(item.title, 'Brave title')),
    content: snippets.join('\n\n'), pageAge };
}

/** @param {import('./shared.mjs').SearchOptions} options */
export async function search(options) {
  const input = limits(options);
  const settings = { count: input.maxResults, extra_snippets: 'true' };
  await start(input, settings);
  const data = await withRequestTimeout(input.signal,
    get => get(searchUrl(input.query, settings), readJsonResponse));
  return bounded(webResults(data).map(value => {
    const row = page(value);
    return { url: sourceUrl(row.url), content: row.content,
      ...(input.includeMetadata ? { metadata: metadata(providerId, { title: row.title, page_age: row.pageAge },
        { page_age: 'estimated_publication' }) } : {}) };
  }), input);
}

// Structured records use the same `path: value` lines as the WebIQ cards the scorer already reads.
const scalar = value => typeof value === 'string' ? JSON.stringify(value) : String(value);
function flatten(value, path, lines) {
  if (value === undefined) return lines;
  if (value === null || typeof value !== 'object') lines.push(`${path}: ${scalar(value)}`);
  else if (Array.isArray(value)) value.forEach((item, index) => flatten(item, `${path}[${index}]`, lines));
  else for (const [key, item] of Object.entries(value)) flatten(item, `${path}.${key}`, lines);
  return lines;
}

// Brave reports rich clocks as Unix epochs. The judge can only use a clock printed in the evidence,
// so each one is also printed as ISO 8601 UTC next to the raw value (a unit conversion, not a new clock).
function isoFromEpoch(value, unit, label) {
  if (value == null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Brave ${label} must be a positive epoch number`);
  }
  return new Date(unit === 'ms' ? value : value * 1000).toISOString();
}

// Brave reports when it served the weather data as local `current_time_iso` plus `tzoffset` seconds.
// Passing it as the provider-reported crawl time (sourceMetadata.providerReportedCrawledAt, as WebIQ
// does) lets the scorer treat the card as a live retrieval: an observation clock
// stamped between requestTime and that serve time is clamped to requestTime instead of being rejected
// as a future clock. Brave's own clocks are unchanged.
function servedAt(weather) {
  const local = weather.current_time_iso;
  const offset = weather.location?.tzoffset;
  if (typeof local !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/u.test(local) ||
    typeof offset !== 'number' || !Number.isInteger(offset)) return undefined;
  const ms = Date.parse(`${local}Z`) - offset * 1000;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function weatherCard(weather, provider) {
  const location = record(weather.location, 'Brave weather location');
  const place = [location.name, location.state, location.country]
    .filter(part => typeof part === 'string' && part.trim()).join(', ');
  const lines = [`BRAVE WEATHER STRUCTURED DATA — Weather for ${place}`, 'STRUCTURED FIELD PATHS',
    `source.provider: ${scalar(provider)}`, 'source.vertical: "weather"', `weather.location: ${scalar(place)}`,
    // The payload has no unit field; Brave returns metric values (e.g. Miami 20.6, Aspen -4.3 in December).
    'weather.units.temperature: "celsius"'];
  if (weather.current_weather != null) {
    const { ts, temp, ...rest } = record(weather.current_weather, 'Brave current_weather');
    const observedAt = isoFromEpoch(ts, 's', 'current_weather.ts');
    if (observedAt) lines.push(`weather.currentWeather.observedAt: ${scalar(observedAt)}`,
      `weather.currentWeather.observedAtUnix: ${ts}`);
    if (temp !== undefined) lines.push(`weather.currentWeather.temperature: ${scalar(temp)}`);
    flatten(rest, 'weather.currentWeather', lines);
  }
  // daily/hours3 forecasts stay in the retained raw response but are not current-observation evidence.
  return { title: `Weather for ${place}`, lines, crawledAt: servedAt(weather) };
}

function stockCard(stock, provider) {
  const quote = stock.quote == null ? {} : record(stock.quote, 'Brave stock quote');
  const name = typeof quote.company_name === 'string' ? quote.company_name : stock.asset_info?.name;
  const title = [name, quote.symbol && `(${quote.symbol})`].filter(Boolean).join(' ') || 'Stock quote';
  const lines = [`BRAVE STOCKS STRUCTURED DATA — ${title}`, 'STRUCTURED FIELD PATHS',
    `source.provider: ${scalar(provider)}`, 'source.vertical: "stocks"'];
  flatten(stock.asset_info, 'stock.asset_info', lines);
  if (stock.time_range !== undefined) flatten(stock.time_range, 'stock.time_range', lines);
  const latest = isoFromEpoch(quote.latest_update, 'ms', 'quote.latest_update');
  for (const [key, value] of Object.entries(quote)) {
    flatten(value, `stock.quote.${key}`, lines);
    if (key === 'latest_update' && latest) lines.push(`stock.quote.latest_update_utc: ${scalar(latest)}`);
  }
  flatten(stock.exchange_info, 'stock.exchange_info', lines);
  // Intraday timeseries bars stay in the retained raw response; the quote is the latest-price evidence.
  return { title, lines };
}

function richCards(data) {
  return resultsArray(record(data, 'Brave rich response')).map((value, index) => {
    const item = record(value, 'Brave rich result');
    const provider = item.provider?.name == null ? 'unknown' : text(item.provider.name, 'Brave rich provider');
    const card = item.subtype === 'weather' && item.weather != null
      ? weatherCard(record(item.weather, 'Brave weather'), provider)
      : item.subtype === 'stocks' && item.stock != null
        ? stockCard(record(item.stock, 'Brave stock'), provider)
        : { title: `Brave ${item.subtype ?? 'rich'} result`, lines: flatten(item, `rich[${index}]`,
          [`BRAVE RICH STRUCTURED DATA — ${item.subtype ?? 'unknown'}`, 'STRUCTURED FIELD PATHS']) };
    return { title: card.title, content: card.lines.join('\n'), crawledAt: card.crawledAt };
  });
}

export async function searchFullResponse(options) {
  const input = limits(options);
  const settings = { count: input.maxResults, extra_snippets: 'true', enable_rich_callback: '1',
    rich_callback_endpoint: '/res/v1/web/rich' };
  const { rich_callback_endpoint: _, ...query } = settings;
  await start(input, settings);
  const raw = await withRequestTimeout(input.signal, async get => {
    const webBody = await get(searchUrl(input.query, query), response => response.text());
    const callbackKey = JSON.parse(webBody)?.rich?.hint?.callback_key;
    if (callbackKey == null) return `{"web":${webBody},"rich":null}`;
    if (typeof callbackKey !== 'string' || !callbackKey.trim()) throw new Error('Brave rich callback_key is invalid');
    const url = new URL(richEndpoint);
    url.searchParams.set('callback_key', callbackKey);
    const richBody = await get(url, response => response.text());
    // Both raw bodies are retained together as the one captured response for this search.
    return `{"web":${webBody},"rich":${richBody}}`;
  });
  const { data } = portable.retainSearchResponse(raw, providerId, input);
  const cards = data.rich == null ? [] : richCards(data.rich);
  const rows = webResults(data.web).map(page);
  return portable.retainAllResponseResults(data, [
    ...cards.map(card => ({ url: '', title: card.title, content: card.content,
      contentKind: 'structured-records',
      ...(card.crawledAt ? { sourceMetadata: { providerReportedCrawledAt: card.crawledAt } } : {}) })),
    ...rows.map(row => ({ url: sourceUrl(row.url), title: row.title, content: row.content,
      ...(row.pageAge ? { sourceMetadata: { providerEstimatedPublishedAt: row.pageAge.slice(0, 512) } } : {}) })),
  ].map((row, index) => ({
    label: `C${index + 1}`,
    ...row,
    snippet: row.content.slice(0, 300),
    tokenCount: Math.ceil(row.content.length / 4),
    sourceProvider: providerId,
  })));
}
