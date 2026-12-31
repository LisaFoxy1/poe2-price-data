import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LEAGUE = "Conquerors of Wraeclast";
const CATEGORY = "UniqueFlasks";

const MAX_RESPONSE_SIZE = 5 * 1024 * 1024;

const url = new URL(
  "https://poe.ninja/poe2/api/economy/stash/current/item/overview"
);

url.searchParams.set("league", LEAGUE);
url.searchParams.set("type", CATEGORY);

const response = await fetch(url, {
  headers: {
    Accept: "application/json",
    "User-Agent":
      "PoE2UniqueTracker/0.3.0 (+https://github.com/LisaFoxy1/poe2-unique-tracker)"
  },
  redirect: "error",
  signal: AbortSignal.timeout(30000)
});

if (!response.ok) {
  throw new Error(`poe.ninja returned HTTP ${response.status}`);
}

if (!response.headers.get("content-type")?.includes("application/json")) {
  throw new Error("Unexpected response format");
}

const chunks = [];
let totalSize = 0;

for await (const chunk of response.body) {
  totalSize += chunk.length;

  if (totalSize > MAX_RESPONSE_SIZE) {
    throw new Error("Price response is too large");
  }

  chunks.push(Buffer.from(chunk));
}

const data = JSON.parse(
  Buffer.concat(chunks).toString("utf8")
);

if (
  !data.core ||
  !Array.isArray(data.lines) ||
  data.lines.length === 0 ||
  data.lines.length > 30000
) {
  throw new Error("Invalid price data structure");
}

const currencies = ["exalted", "chaos", "divine"];
const primary = data.core.primary;

if (!currencies.includes(primary)) {
  throw new Error("Unexpected primary currency");
}

const rates = {};

for (const currency of currencies) {
  const rate =
    currency === primary
      ? 1
      : data.core.rates?.[currency];

  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error(`Invalid exchange rate: ${currency}`);
  }

  rates[currency] = rate;
}

function isValidText(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 300
  );
}

const items = data.lines
  .filter(line =>
    line &&
    isValidText(line.itemId) &&
    isValidText(line.detailsId) &&
    isValidText(line.name) &&
    isValidText(line.baseType) &&
    Number.isFinite(line.primaryValue) &&
    line.primaryValue > 0
  )
  .map(line => ({
    itemId: line.itemId,
    detailsId: line.detailsId,
    name: line.name,
    baseType: line.baseType,

    variant: line.variant ?? null,

    corrupted:
      typeof line.corrupted === "boolean"
        ? line.corrupted
        : null,

    listingCount:
      Number.isSafeInteger(line.listingCount) &&
      line.listingCount >= 0
        ? line.listingCount
        : null,

    prices: {
      exalted: line.primaryValue * rates.exalted,
      chaos: line.primaryValue * rates.chaos,
      divine: line.primaryValue * rates.divine
    }
  }));

if (items.length === 0) {
  throw new Error("No valid unique prices found");
}

const snapshot = {
  schemaVersion: 1,
  source: "poe.ninja",
  fetchedAt: new Date().toISOString(),
  league: LEAGUE,
  category: CATEGORY,
  primaryCurrency: primary,
  rates,
  items
};

await writeFile(
  join(tmpdir(), "poe2-price-test.json"),
  JSON.stringify(snapshot, null, 2)
);

await mkdir("public", { recursive: true });

await writeFile(
  "public/health.json",
  JSON.stringify({
    schemaVersion: 1,
    status: "ok",
    test: true,
    source: snapshot.source,
    fetchedAt: snapshot.fetchedAt,
    league: LEAGUE,
    category: CATEGORY,
    itemCount: items.length
  }, null, 2)
);

console.log(`Successfully processed ${items.length} unique price entries.`);
console.log(`Primary currency: ${primary}`);
console.log("Exchange rates:", rates);
