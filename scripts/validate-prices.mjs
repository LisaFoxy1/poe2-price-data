import { readFile, mkdir, writeFile } from "node:fs/promises";

const CURRENCIES = ["exalted", "chaos", "divine"];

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

function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function validText(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 300
  );
}

function validPrice(value) {
  return Number.isFinite(value) && value > 0;
}

const raw = await readFile(".price-cache/prices-test.json");

check(
  raw.length <= 10 * 1024 * 1024,
  "Snapshot exceeds maximum allowed size"
);

const snapshot = JSON.parse(raw.toString("utf8"));

check(snapshot.schemaVersion === 1, "Invalid schema version");
check(snapshot.source === "poe.ninja", "Invalid price source");

check(
  Number.isFinite(Date.parse(snapshot.fetchedAt)),
  "Invalid snapshot timestamp"
);

check(
  Array.isArray(snapshot.leagues) &&
  snapshot.leagues.length > 0 &&
  snapshot.leagues.length <= 50,
  "Invalid league information"
);

let totalItems = 0;
let currentLeagueHasPrices = false;

for (const league of snapshot.leagues) {
  check(validText(league.id), "Invalid league ID");
  check(validText(league.name), "Invalid league name");

  check(
    Array.isArray(league.categories) &&
    league.categories.length === CATEGORIES.length &&
    CATEGORIES.every(name =>
      league.categories.some(category => category.category === name)
    ),
    `Missing categories in ${league.name}`
  );

  let leagueItems = 0;

  for (const category of league.categories) {
    check(
      ["ok", "no-data", "unavailable"].includes(category.status),
      "Invalid category status"
    );

    check(Array.isArray(category.items), "Invalid items array");

    check(
      category.rejectedCount === 0,
      `Unexpected rejected entries in ${league.name}: ${category.category}`
    );

    check(
      category.sourceCount === category.items.length,
      "Price entry count does not match"
    );

    check(
      category.status === "ok"
        ? category.items.length > 0
        : category.items.length === 0,
      "Category status does not match its contents"
    );

    if (category.status !== "ok") {
      continue;
    }

    check(
      CURRENCIES.includes(category.primaryCurrency),
      "Invalid primary currency"
    );

    check(
      category.rates?.[category.primaryCurrency] === 1,
      "Invalid primary exchange rate"
    );

    for (const item of category.items) {
      check(validText(item.name), "Invalid item name");
      check(validText(item.baseType), "Invalid base type");
      check(validText(item.itemId), "Invalid item ID");
      check(validText(item.detailsId), "Invalid details ID");

      check(
        item.variant === null ||
        validText(item.variant) ||
        Number.isSafeInteger(item.variant),
        "Invalid item variant"
      );

      check(
        item.corrupted === null ||
        typeof item.corrupted === "boolean",
        "Invalid corruption status"
      );

      check(
        item.listingCount === null ||
        (
          Number.isSafeInteger(item.listingCount) &&
          item.listingCount >= 0
        ),
        "Invalid listing count"
      );

      const primaryPrice = item.prices?.[category.primaryCurrency];

      check(validPrice(primaryPrice), "Invalid primary price");

      for (const currency of CURRENCIES) {
        const rate = category.rates[currency];
        const price = item.prices[currency];

        if (rate === null) {
          check(price === null, "Unexpected currency price");
        } else {
          check(validPrice(rate), "Invalid exchange rate");
          check(validPrice(price), "Invalid item price");

          check(
            price === primaryPrice * rate,
            "Incorrect currency conversion"
          );
        }
      }

      totalItems++;
      leagueItems++;
    }
  }

  if (league.id === snapshot.currentLeague && leagueItems > 0) {
    currentLeagueHasPrices = true;
  }
}

check(currentLeagueHasPrices, "Current league has no valid prices");
check(totalItems > 0, "Snapshot contains no valid prices");

await mkdir("public", { recursive: true });

await writeFile(
  "public/prices.json",
  JSON.stringify(snapshot)
);

console.log("Price snapshot validated successfully.");
console.log(`Total validated price entries: ${totalItems}`);
console.log("Created public/prices.json");