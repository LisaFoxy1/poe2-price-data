import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const API_BASE = "https://poe.ninja/poe2/api/economy";

const CATEGORIES = [
  "UniqueWeapons",
  "UniqueArmours",
  "UniqueAccessories",
  "UniqueFlasks",
  "UniqueCharms",
  "UniqueJewels",
  "UniqueSanctumRelics",
  "UniqueTablets"
];

const CURRENCIES = [
  "exalted",
  "chaos",
  "divine"
];

const MAX_RESPONSE_SIZE = 10 * 1024 * 1024;
const REQUEST_DELAY = 1000;

function isValidText(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 300
  );
}

async function fetchJson(url, allowNotFound = false) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent":
        "PoE2UniqueTracker/0.3.0 (+https://github.com/LisaFoxy1/poe2-unique-tracker)"
    },
    redirect: "error",
    signal: AbortSignal.timeout(30000)
  });

  if (response.status === 404 && allowNotFound) {
    await response.body?.cancel();
    return null;
  }

  if (!response.ok) {
    throw new Error(
      `poe.ninja returned HTTP ${response.status}`
    );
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

  return JSON.parse(
    Buffer.concat(chunks).toString("utf8")
  );
}

async function getLeagues() {
  const data = await fetchJson(`${API_BASE}/leagues`);

  if (
    !Array.isArray(data) ||
    data.length === 0 ||
    data.length > 50 ||
    !data.every(league =>
      isValidText(league?.id) &&
      isValidText(league?.name)
    )
  ) {
    throw new Error("Invalid league information");
  }

  return data.map(league => ({
    id: league.id,
    name: league.name
  }));
}

async function getCategoryPrices(league, category) {
  const url = new URL(
    `${API_BASE}/stash/current/item/overview`
  );

  url.searchParams.set("league", league.id);
  url.searchParams.set("type", category);

  const data = await fetchJson(url, true);

  if (data === null) {
    return {
      category,
      status: "unavailable",
      sourceCount: 0,
      rejectedCount: 0,
      items: []
    };
  }

  if (
    !Array.isArray(data.lines) ||
    data.lines.length > 30000
  ) {
    throw new Error(`Invalid data for ${category}`);
  }

  if (data.lines.length === 0) {
    return {
      category,
      status: "no-data",
      sourceCount: 0,
      rejectedCount: 0,
      items: []
    };
  }

  const primary = data.core?.primary;

  if (!CURRENCIES.includes(primary)) {
    throw new Error("Unexpected primary currency");
  }

  const rates = {};

  for (const currency of CURRENCIES) {
    const rate =
      currency === primary
        ? 1
        : data.core.rates?.[currency];

    rates[currency] =
      Number.isFinite(rate) && rate > 0
        ? rate
        : null;
  }

  const items = [];

  for (const line of data.lines) {
    if (
      !line ||
      !isValidText(line.itemId) ||
      !isValidText(line.detailsId) ||
      !isValidText(line.name) ||
      !isValidText(line.baseType) ||
      !Number.isFinite(line.primaryValue) ||
      line.primaryValue <= 0
    ) {
      continue;
    }

    const variant = line.variant ?? null;

    if (
      variant !== null &&
      !isValidText(variant) &&
      !Number.isSafeInteger(variant)
    ) {
      continue;
    }

    const prices = {};

    for (const currency of CURRENCIES) {
      const rate = rates[currency];

      const value =
        rate === null
          ? null
          : line.primaryValue * rate;

      prices[currency] =
        Number.isFinite(value) && value > 0
          ? value
          : null;
    }

    items.push({
      itemId: line.itemId,
      detailsId: line.detailsId,
      name: line.name,
      baseType: line.baseType,
      variant,

      corrupted:
        typeof line.corrupted === "boolean"
          ? line.corrupted
          : null,

      listingCount:
        Number.isSafeInteger(line.listingCount) &&
        line.listingCount >= 0
          ? line.listingCount
          : null,

      prices
    });
  }

  if (items.length === 0) {
    throw new Error(`No valid price entries in ${category}`);
  }

  return {
    category,
    status: "ok",
    fetchedAt: new Date().toISOString(),
    primaryCurrency: primary,
    rates,
    sourceCount: data.lines.length,
    rejectedCount: data.lines.length - items.length,
    items
  };
}

const leagues = await getLeagues();

const currentLeague = leagues[0];

const selectedLeagues = leagues.filter(
  league =>
    league.id === currentLeague.id ||
    league.id === "Standard"
);

console.log("Available leagues:", leagues);
console.log("Current league:", currentLeague.name);

const snapshot = {
  schemaVersion: 1,
  source: "poe.ninja",
  fetchedAt: null,
  currentLeague: currentLeague.id,
  availableLeagues: leagues,
  leagues: []
};

for (const league of selectedLeagues) {
  console.log(`\nProcessing ${league.name}`);

  const leagueData = {
    id: league.id,
    name: league.name,
    categories: []
  };

  for (const category of CATEGORIES) {
    await delay(REQUEST_DELAY);

    const result = await getCategoryPrices(
      league,
      category
    );

    leagueData.categories.push(result);

    console.log(
      `${category}: ${result.items.length} entries` +
      ` (${result.status}, ${result.rejectedCount} rejected)`
    );
  }

  const hasPrices = leagueData.categories.some(
  category => category.items.length > 0
);

if (!hasPrices && league.id === currentLeague.id) {
  throw new Error(`No valid prices for ${league.name}`);
}

leagueData.status = hasPrices ? "ok" : "no-data";

if (!hasPrices) {
  console.log(`No pricing data available for ${league.name}`);
}

  snapshot.leagues.push(leagueData);
}

snapshot.fetchedAt = new Date().toISOString();

await mkdir(".price-cache", { recursive: true });

await writeFile(
  ".price-cache/prices-test.json",
  JSON.stringify(snapshot, null, 2)
);

const health = {
  schemaVersion: 1,
  status: "ok",
  test: false,
  source: snapshot.source,
  fetchedAt: snapshot.fetchedAt,
  currentLeague: snapshot.currentLeague,
  availableLeagues: leagues,

  leagues: snapshot.leagues.map(league => ({
      name: league.name,
      status: league.status,

    itemCount: league.categories.reduce(
      (total, category) => total + category.items.length,
      0
    ),

    categories: league.categories.map(category => ({
      name: category.category,
      status: category.status,
      itemCount: category.items.length,
      rejectedCount: category.rejectedCount,
      rates: category.rates ?? null
    }))
  }))
};

await mkdir("public", { recursive: true });

await writeFile(
  "public/health.json",
  JSON.stringify(health, null, 2)
);

console.log("\nPrice generation completed successfully.");