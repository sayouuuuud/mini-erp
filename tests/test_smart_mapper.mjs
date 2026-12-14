import assert from "node:assert/strict";
import { test } from "node:test";
import {
  detectMapping,
  normalizeProducts,
  normalizeProductsDetailed,
  inspectPayload,
  parsePriceValue,
  readSource,
  validateSource,
} from "../server/connectors.mjs";

test("parsePriceValue cleans currency symbols, codes, commas and rejects non-prices", () => {
  assert.equal(parsePriceValue(4.99), 4.99);
  assert.equal(parsePriceValue(0), 0);
  assert.equal(parsePriceValue("4.99"), 4.99);
  assert.equal(parsePriceValue("$4.99"), 4.99);
  assert.equal(parsePriceValue("10.50 USD"), 10.5);
  assert.equal(parsePriceValue("USD 19.99"), 19.99);
  assert.equal(parsePriceValue("1,250.75"), 1250.75);
  assert.equal(parsePriceValue("12,50 €"), 12.5);
  assert.equal(parsePriceValue("250 ج.م"), 250);
  assert.ok(Number.isNaN(parsePriceValue("")));
  assert.ok(Number.isNaN(parsePriceValue(null)));
  assert.ok(Number.isNaN(parsePriceValue(true)));
  assert.ok(Number.isNaN(parsePriceValue(-5)));
  assert.ok(Number.isNaN(parsePriceValue("2026-12-11")));
  assert.ok(Number.isNaN(parsePriceValue("https://example.com/12")));
  assert.ok(Number.isNaN(parsePriceValue("invalid")));
});

test("detectMapping handles non-standard container names like games, offers, response.catalog", () => {
  const payload = {
    status: "ok",
    games: [
      {
        game_id: "g-1",
        games: "PUBG Mobile 60 UC",
        cost_usd: "$0.99",
        icon: "https://cdn.example.com/pubg.png",
        desc: "Instant PUBG Mobile UC top-up for global accounts.",
        qty: "50",
        status: "in_stock",
      },
      {
        game_id: "g-2",
        games: "Free Fire 100 Diamonds",
        cost_usd: "$1.25",
        icon: "https://cdn.example.com/ff.webp",
        desc: "Official Free Fire diamonds delivery.",
        qty: "120",
        status: "available",
      },
    ],
  };

  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "games");
  assert.equal(mapping.id, "game_id");
  assert.equal(mapping.name, "games");
  assert.equal(mapping.price, "cost_usd");
  assert.equal(mapping.image, "icon");
  assert.equal(mapping.description, "desc");
  assert.equal(mapping.stock, "qty");
  assert.equal(mapping.available, "status");

  const products = normalizeProducts(payload, { mapping, currency: "USD" });
  assert.equal(products.length, 2);
  assert.deepEqual(products[0], {
    externalId: "g-1",
    parentExternalId: "g-1",
    name: "PUBG Mobile 60 UC",
    price: 0.99,
    currency: "USD",
    image: "https://cdn.example.com/pubg.png",
    description: "Instant PUBG Mobile UC top-up for global accounts.",
    stock: 50,
    available: true,
  });
});

test("detectMapping disambiguates product array from sibling metadata arrays like categories and banners", () => {
  const payload = {
    banners: [{ url: "https://cdn.example/b1.jpg", label: "Sale" }],
    categories: [
      { id: 1, name: "Action" },
      { id: 2, name: "RPG" },
    ],
    response: {
      offers: [
        {
          _id: "offer-10",
          ItemTitle: "Valorant 1000 VP",
          UnitPrice: "9.50 USD",
          CoverPhoto: "https://cdn.example/val.jpg",
          About: "Riot Games Valorant Points digital delivery.",
          CategoryName: "Valorant",
        },
        {
          _id: "offer-11",
          ItemTitle: "Roblox 800 Robux",
          UnitPrice: "10.00 USD",
          CoverPhoto: "https://cdn.example/rbx.jpg",
          About: "Official Roblox gift voucher.",
          CategoryName: "Roblox",
        },
      ],
    },
  };

  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "response.offers");
  assert.equal(mapping.id, "_id");
  assert.equal(mapping.name, "ItemTitle");
  assert.equal(mapping.price, "UnitPrice");
  assert.equal(mapping.image, "CoverPhoto");
  assert.equal(mapping.description, "About");
  assert.equal(mapping.game, "CategoryName");
});

test("detectMapping detects sparse optional fields (image, description, game) even when some rows have null", () => {
  const payload = {
    catalog: [
      {
        code: "P1",
        item: "Steam $10",
        price: 10,
        images: null,
        summary: null,
      },
      {
        code: "P2",
        item: "Steam $20",
        price: 20,
        images: ["https://cdn.example/steam20.png"],
        summary: "Redeemable on US Steam accounts.",
      },
      {
        code: "P3",
        item: "Steam $50",
        price: 50,
        images: [],
        summary: "",
      },
    ],
  };

  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "catalog");
  assert.equal(mapping.id, "code");
  assert.equal(mapping.name, "item");
  assert.equal(mapping.price, "price");
  assert.equal(mapping.image, "images.0");
  assert.equal(mapping.description, "summary");

  const products = normalizeProducts(payload, { mapping, currency: "USD" });
  assert.equal(products.length, 3);
  assert.equal(products[0].image, undefined);
  assert.equal(products[1].image, "https://cdn.example/steam20.png");
  assert.equal(products[1].description, "Redeemable on US Steam accounts.");
});

test("detectMapping uses content-based heuristics when field names are completely unfamiliar", () => {
  const payload = {
    my_weird_list: [
      {
        k_ref: "X001",
        lbl_txt: "Call of Duty 80 CP",
        mabla8: "$1.10",
        sura_link: "https://cdn.example/cod.webp",
        tafaseel_long:
          "Official Call of Duty Mobile CP instant top-up directly via Player ID.",
      },
      {
        k_ref: "X002",
        lbl_txt: "Call of Duty 420 CP",
        mabla8: "$4.85",
        sura_link: "https://cdn.example/cod420.webp",
        tafaseel_long:
          "Fast automated delivery for Call of Duty Mobile CP packages worldwide.",
      },
    ],
  };

  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "my_weird_list");
  assert.equal(mapping.id, "k_ref");
  assert.equal(mapping.name, "lbl_txt");
  assert.equal(mapping.price, "mabla8");
  assert.equal(mapping.image, "sura_link");
  assert.equal(mapping.description, "tafaseel_long");
});

test("detectMapping flattens nested games[].packages structures and inherits parent game name, image, description", () => {
  const payload = {
    games: [
      {
        id: "pubg",
        name: "PUBG Mobile",
        image: "https://cdn.example/pubg.png",
        description: "Global PUBG Mobile UC recharge.",
        packages: [
          { id: "1", title: "60 UC", price: 0.99 },
          { id: "2", title: "325 UC", price: 4.99 },
        ],
      },
      {
        id: "ff",
        name: "Free Fire",
        image: "https://cdn.example/ff.png",
        description: "Garena Free Fire Diamonds.",
        packages: [
          { id: "1", title: "100 Diamonds", price: 1.1 },
        ],
      },
    ],
  };

  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "games[].packages");
  assert.equal(mapping.price, "price");
  assert.equal(mapping.game, "$parent.name");
  assert.equal(mapping.image, "$parent.image");
  assert.equal(mapping.description, "$parent.description");

  const products = normalizeProducts(payload, { mapping, currency: "USD" });
  assert.equal(products.length, 3);
  // Colliding child IDs across different parent games become unique composite IDs
  assert.equal(new Set(products.map((p) => p.externalId)).size, 3);
  assert.equal(products[0].game, "PUBG Mobile");
  assert.equal(products[0].gameImage, "https://cdn.example/pubg.png");
  assert.equal(products[0].image, undefined);
  assert.equal(products[0].gameDescription, "Global PUBG Mobile UC recharge.");
  assert.equal(products[0].description, undefined);
  assert.equal(products[2].game, "Free Fire");
});

test("detectMapping supports keyed object-map catalogs like { games: { pubg: {...}, ff: {...} } }", () => {
  const payload = {
    games: {
      pubg_60: {
        title: "PUBG 60 UC",
        price: 1.0,
        logo: "https://cdn.example/pubg.jpg",
      },
      ff_100: {
        title: "Free Fire 100 Diamonds",
        price: 1.2,
        logo: "https://cdn.example/ff.jpg",
      },
    },
  };

  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "games{}");
  assert.equal(mapping.id, "$key");
  assert.equal(mapping.name, "title");
  assert.equal(mapping.price, "price");
  assert.equal(mapping.image, "logo");

  const products = normalizeProducts(payload, { mapping, currency: "USD" });
  assert.equal(products.length, 2);
  assert.equal(products[0].externalId, "pubg_60");
  assert.equal(products[1].externalId, "ff_100");
});

test("normalizeProductsDetailed skips malformed rows when valid rows exist and reports skippedCount", async () => {
  const payload = {
    games: [
      { id: 1, name: "PUBG 60 UC", price: 1.0 },
      { id: 2, name: "Broken Item No Price", price: null },
      { id: 3, name: "", price: 2.5 },
      { id: 4, name: "Free Fire 100D", price: "$1.20" },
    ],
  };

  const mapping = detectMapping(payload);
  const detailed = normalizeProductsDetailed(payload, {
    mapping,
    currency: "USD",
  });
  assert.equal(detailed.products.length, 2);
  assert.equal(detailed.skippedCount, 2);
  assert.deepEqual(
    detailed.products.map((p) => p.externalId),
    ["1", "4"],
  );

  const config = validateSource({
    endpoint: "https://supplier.example/games",
    authType: "none",
  });
  const preview = await readSource(config, "", undefined, {
    preview: true,
    jsonReader: async () => payload,
  });
  assert.equal(preview.products.length, 2);
  assert.equal(preview.skippedCount, 2);
  assert.equal(preview.mapping.items, "games");
  assert.ok(Array.isArray(preview.availableFields));
  assert.ok(preview.availableFields.some((f) => f.path === "price"));
});

test("inspectPayload lists discovered fields and redacts API keys from sample values", () => {
  const payload = {
    games: [
      {
        id: "1",
        name: "Game A",
        price: 5,
        secret_echo: "super-secret-token-123",
      },
    ],
  };
  const info = inspectPayload(payload, "games", "super-secret-token-123");
  assert.ok(info.availableFields.some((f) => f.path === "name"));
  const leaked = info.availableFields.find((f) =>
    String(f.sample).includes("super-secret-token-123"),
  );
  assert.equal(leaked, undefined);
});

test("detectMapping handles localized object fields like name.en and description.en", () => {
  const payload = {
    data: {
      games: [
        {
          id: "g1",
          name: { en: "Genshin Impact 60 Genesis", ar: "قنشن إمباكت 60" },
          description: { en: "Instant top-up via UID", ar: "شحن فوري بالـ UID" },
          pricing: { usd: 0.99 },
          media: { thumbnail: "https://cdn.example/genshin.png" },
        },
      ],
    },
  };
  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "data.games");
  assert.equal(mapping.price, "pricing.usd");
  assert.equal(mapping.image, "media.thumbnail");
  assert.ok(mapping.name === "name.en" || mapping.name === "name.ar");
  assert.ok(
    mapping.description === "description.en" ||
      mapping.description === "description.ar",
  );
});

test("detectMapping handles root array with no id field (falls back to unique name) and out_of_stock status", () => {
  const payload = [
    {
      game: "PUBG Mobile 60 UC",
      price: { amount: "0.99", currency: "USD" },
      images: [{ url: "https://cdn.example/pubg.png" }],
      details: "Fast automated delivery",
      stock_status: "out_of_stock",
    },
    {
      game: "PUBG Mobile 325 UC",
      price: { amount: "4.99", currency: "USD" },
      images: [{ url: "https://cdn.example/pubg325.png" }],
      details: "Fast automated delivery",
      stock_status: "in_stock",
    },
  ];
  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "");
  assert.equal(mapping.name, "game");
  assert.equal(mapping.id, "game");
  assert.equal(mapping.price, "price.amount");
  assert.equal(mapping.image, "images.0.url");
  assert.equal(mapping.description, "details");
  assert.equal(mapping.available, "stock_status");

  const products = normalizeProducts(payload, { mapping, currency: "USD" });
  assert.equal(products.length, 2);
  assert.equal(products[0].available, false);
  assert.equal(products[1].available, true);
});

test("never treats a top-up quantity as a supplier price", () => {
  assert.throws(() => detectMapping([{id:1,item:"PUBG",diamonds:500}]));
});

test("supports a single keyed product and fields appearing after sampling", () => {
  const keyed = {games:{pubg:{name:"PUBG",price:5}}};
  assert.equal(normalizeProducts(keyed,{mapping:detectMapping(keyed),currency:"USD"})[0].externalId,"pubg");
  const rows=Array.from({length:31},(_,id)=>({id,name:"Game "+id,price:5}));
  rows[30].image="https://example.org/cover.png";
  assert.equal(normalizeProducts(rows,{mapping:detectMapping(rows),currency:"USD",autoDetect:true})[30].image,rows[30].image);
});

test("auto mapping handles alternate names per row without changing explicit mapping", () => {
  const rows=[{id:1,item:"PUBG",price:5},{id:2,games:"Free Fire",price:6}];
  assert.equal(normalizeProducts(rows,{mapping:detectMapping(rows),currency:"USD",autoDetect:true}).length,2);
});

test("explicit supplier currencies are preserved instead of relabelled", () => {
  const rows=[{id:1,name:"PUBG",price:"12,50 €"}];
  assert.equal(normalizeProducts(rows,{mapping:detectMapping(rows),currency:"USD"})[0].currency,"EUR");
});

test("skipped rows count toward total instead of implying missing pages", async () => {
  const result=await readSource({endpoint:"https://example.org/products",autoDetect:true,currency:"USD"},"",undefined,{
    jsonReader:async()=>({total:2,items:[{id:1,name:"PUBG",price:5},{id:2,name:"FF",price:null}]})
  });
  assert.equal(result.products.length,1);
  assert.equal(result.skippedCount,1);
});

test("currency conflicts fail safely and explicit manual names remain authoritative", () => {
  const rows=[{id:1,name:"PUBG",price:"5 EUR",currency:"USD"}];
  assert.throws(()=>normalizeProducts(rows,{mapping:detectMapping(rows),currency:"USD"}),/عملة/);
  const mixed=[{id:1,item:"PUBG",price:5},{id:2,games:"FF",price:6}];
  const result=normalizeProductsDetailed(mixed,{mapping:detectMapping(mixed),autoDetect:false,currency:"USD"});
  assert.equal(result.skippedCount,1);
});

test("worker refuses incomplete snapshots before applying any offers", async () => {
  const {createSupplierWorker}=await import("../server/supplier-worker.mjs");
  const source={id:"test",revision:1,syncEnabled:true,selectedIds:null};
  let applied=0,failed=0;
  const worker=createSupplierWorker({get:()=>source},{
    success:()=>{applied++;},failure:()=>{failed++;}
  },{reader:async()=>({products:[{externalId:"1",name:"PUBG",price:5}],skippedCount:1})});
  await assert.rejects(()=>worker.sync("test"),/آخر لقطة سليمة/);
  assert.equal(applied,0);
  assert.equal(failed,1);
});

test("pagination advances over malformed entries without repeating products", async () => {
  const {collectSourcePages}=await import("../server/connectors.mjs");
  const positions=[];
  const result=await collectSourcePages({
    endpoint:"https://example.org/products",
    pagination:{mode:"offset",parameter:"offset",sizeParameter:"limit",start:0,pageSize:2,maxPages:3,delayMs:0}
  },"",async source=>{
    const offset=Number(new URL(source.endpoint).searchParams.get("offset"));
    positions.push(offset);
    return offset===0 ? {products:[{externalId:"1"}],skippedCount:1,totalRows:2,total:3} :
      {products:[{externalId:"3"}],skippedCount:0,totalRows:1,total:3};
  },async()=>{});
  assert.deepEqual(positions,[0,2]);
  assert.equal(result.products.length,2);
  assert.equal(result.totalRows,3);
});

test("plain unfamiliar decimal quantities cannot silently become prices", () => {
  assert.throws(()=>detectMapping([{id:1,name:"PUBG",diamonds:12.5}]));
});

test("automatic detection resolves renamed product identifiers on different rows", () => {
  const rows=[{id:"p1",item:"PUBG",price:5},{sku:"p2",games:"FF",price:6}];
  const products=normalizeProducts(rows,{mapping:detectMapping(rows),autoDetect:true,currency:"USD"});
  assert.deepEqual(products.map(p=>p.externalId),["p1","p2"]);
});

test("catalog parent totals and starting prices are not saleable offers", () => {
  for (const row of [
    {id:1,name:"PUBG",total_price:1000,packages_count:3},
    {id:1,name:"PUBG",price:1000,variants_count:3},
    {id:1,name:"PUBG",price:1000,has_variants:true},
    {id:1,name:"PUBG",price:1000,packages:[{id:"a",name:"60 UC"}]},
    {id:1,name:"PUBG",min_price:100},
    {id:968,name:"Ace Racer (PH )",from_price:12925,denom_count:5},
    {id:969,name:"Ace Racer Summary",from_price:12925},
    {id:1,name:"PUBG",face_value:100},
    {id:1,name:"PUBG",price:0},
  ]) {
    assert.throws(()=>normalizeProducts([row],{mapping:detectMapping([row]),currency:"USD",autoDetect:true}));
  }
});

test("child price is never inherited from a parent and explicit cost beats face value", () => {
  const nested={games:[{id:"p",name:"PUBG",price:1000,packages:[{id:"a",name:"60 UC"},{id:"b",name:"600 UC"}]}]};
  assert.throws(()=>normalizeProducts(nested,{mapping:detectMapping(nested),currency:"USD",autoDetect:true}));
  const priced={games:[{id:"p",name:"PUBG",total_price:1000,packages:[{id:"a",name:"60 UC",price:100},{id:"b",name:"600 UC",price:900}]}]};
  const products=normalizeProducts(priced,{mapping:detectMapping(priced),currency:"USD",autoDetect:true});
  assert.deepEqual(products.map(p=>p.price),[100,900]);
  const standalone=[{id:1,name:"gift",face_value:100,cost:92},{id:2,name:"game",price:1000,cost:1000}];
  const mapping=detectMapping(standalone);
  assert.equal(mapping.price,"cost");
  assert.deepEqual(normalizeProducts(standalone,{mapping,currency:"USD"}).map(p=>p.price),[92,1000]);
});

test("child products cannot inherit a parent identifier or availability", () => {
  const payload={games:[{id:"parent",name:"PUBG",stock:50,packages:[{name:"60 UC",price:1},{name:"120 UC",price:2}]}]};
  const mapping={items:"games[].packages",id:"$parent.id",name:"name",price:"price",stock:"$parent.stock"};
  assert.throws(()=>normalizeProducts(payload,{mapping,currency:"USD"}));
  mapping.id="name";
  const products=normalizeProducts(payload,{mapping,currency:"USD"});
  assert.equal(products[0].stock,undefined);
});

test("separate game and offer arrays join by game_id regardless of row ordering", () => {
  const payload={data:{
    games:[{id:"g1",name:"PUBG",image:"https://example.org/pubg.png"},{id:"g2",name:"FF",image:"https://example.org/ff.png"}],
    products:[{id:"p2",game_id:"g2",name:"100 diamonds",price:2},{id:"p1",game_id:"g1",name:"60 UC",price:1}]
  }};
  const mapping=detectMapping(payload);
  const products=normalizeProducts(payload,{mapping,currency:"USD",autoDetect:true});
  assert.deepEqual(products.map(p=>[p.externalId,p.game]),[["p2","FF"],["p1","PUBG"]]);
});

test("unresolved or duplicate game identifiers cannot silently join separate arrays", () => {
  for (const games of [
    [{id:"g1",name:"PUBG"}],
    [{id:"g2",name:"A"},{id:"g2",name:"B"}],
  ]) {
    const payload={games,products:[{id:"p",game_id:"g2",name:"60 UC",price:1}]};
    assert.throws(()=>normalizeProducts(payload,{mapping:detectMapping(payload),currency:"USD",autoDetect:true}),/اللعبة/);
  }
});

test("nested package identifiers stay stable when another game appears on a later page", () => {
  const game = { id: "pubg", name: "PUBG", packages: [{ id: "p", name: "60 UC", price: 1 }] };
  const first = { games: [game] };
  const second = { games: [game, { id: "ff", name: "FF", packages: [{ id: "p", name: "100 Diamonds", price: 2 }] }] };
  const normalize = payload => normalizeProducts(payload, { mapping: detectMapping(payload), autoDetect: true, currency: "USD" });
  assert.equal(normalize(first)[0].externalId, "pubg:p");
  assert.equal(normalize(second)[0].externalId, "pubg:p");
  assert.equal(normalize(second)[1].externalId, "ff:p");
});

test("returns 4-layer model, field provenance, classifications, and enforces zero-price & parent-total rules end-to-end into ERP catalog", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createSourceStore } = await import("../server/source-store.mjs");
  const { createCatalogStore } = await import("../server/catalog-store.mjs");
  const { buildErpCatalog } = await import("../server/erp-catalog.mjs");

  const payload = {
    games: [
      {
        id: "pubg",
        name: "PUBG Mobile",
        image: "https://cdn.example/pubg-cover.png",
        total_price: 1000,
        packages: [
          { id: "p1", name: "60 UC", price: 100 },
          { id: "p2", name: "600 UC", price: 900 },
          { id: "p_noprice", name: "300 UC" },
          { id: "p_zero", name: "Free Bonus", price: 0 },
        ],
      },
      {
        id: "standalone-valid",
        name: "Standalone 1000 Offer",
        price: 1000,
      },
      {
        id: "gift-card",
        name: "Gift 100",
        face_value: 100,
        cost: 92,
      },
    ],
  };

  // Nested path test for PUBG 1000 summary + unpriced children + zero price rejection
  const nestedSource = validateSource({
    endpoint: "https://supplier.example/nested",
    authType: "none",
    currency: "EGP",
    autoDetect: true,
    syncEnabled: true,
  });
  const nestedMapping = detectMapping({ games: [payload.games[0]] });
  const nestedDetailed = normalizeProductsDetailed({ games: [payload.games[0]] }, { ...nestedSource, mapping: nestedMapping });
  assert.deepEqual(nestedDetailed.products.map(p => [p.name, p.price]), [["60 UC", 100], ["600 UC", 900]]);
  assert.equal(nestedDetailed.skippedCount, 2); // p_noprice and p_zero rejected
  assert.equal(nestedDetailed.layers.games.length, 1);
  assert.equal(nestedDetailed.layers.games[0].name, "PUBG Mobile");
  assert.equal(nestedDetailed.layers.packages.length, 2);
  assert.equal(nestedDetailed.layers.offers.length, 2);
  assert.equal(nestedDetailed.provenance["pubg:p1"].price.origin, "imported");
  assert.equal(nestedDetailed.provenance["pubg:p1"].game.path, "$parent.name");

  // Explicit free offer rule allows 0 only when confirmed
  const freeEnabled = normalizeProductsDetailed(
    { games: [{ id: "g1", name: "PUBG", packages: [{ id: "f1", name: "Promo Pack", price: 0, is_free: true }] }] },
    { ...nestedSource, allowFreeOffers: true, mapping: nestedMapping },
  );
  assert.equal(freeEnabled.products.length, 1);
  assert.equal(freeEnabled.products[0].isFree, true);

  // End-to-end into CatalogStore -> buildErpCatalog: standalone 1000 and face_value 100 / cost 92
  const standalonePayload = {
    items: [
      { id: "s1", name: "Standalone 1000 Offer", price: 1000 },
    ],
  };
  const giftPayload = {
    items: [
      { id: "g1", name: "Gift Card $100", face_value: 100, cost: 92 },
    ],
  };
  const standaloneDetailed = normalizeProductsDetailed(standalonePayload, { ...nestedSource, mapping: detectMapping(standalonePayload) });
  const giftMapping = detectMapping(giftPayload);
  assert.equal(giftMapping.price, "cost");
  const giftDetailed = normalizeProductsDetailed(giftPayload, { ...nestedSource, mapping: giftMapping });
  assert.deepEqual([...standaloneDetailed.products, ...giftDetailed.products].map(p => p.price), [1000, 92]);

  const dir = mkdtempSync(join(tmpdir(), "phase1-e2e-"));
  const store = createSourceStore(join(dir, "db.sqlite"), "cd".repeat(32));
  const catalog = createCatalogStore(store);
  try {
    const saved = store.save(nestedSource);
    const now = Date.now();
    catalog.success(
      store.get(saved.id),
      [...nestedDetailed.products, ...standaloneDetailed.products, ...giftDetailed.products],
      now,
      { provenance: { ...nestedDetailed.provenance, ...standaloneDetailed.provenance, ...giftDetailed.provenance } },
    );
    const groups = catalog.catalog(50, now);
    const tree = buildErpCatalog([], groups, {
      rateUSD_EGP: 50,
      manualFixedCostEGP: 0,
      defaultProfitMarginPercent: 0,
      cashbackPercent: 0,
      referralPercent: 0,
      reservePercent: 0,
      developmentPercent: 0,
      offersPercent: 0,
    });
    const allPrices = tree.flatMap(g => g.products.map(p => [p.name, p.calculatedPriceEGP]));
    assert.ok(allPrices.some(([n, p]) => n === "60 UC" && p === 100));
    assert.ok(allPrices.some(([n, p]) => n === "600 UC" && p === 900));
    assert.ok(allPrices.some(([n, p]) => n === "Standalone 1000 Offer" && p === 1000));
    assert.ok(allPrices.some(([n, p]) => n === "Gift Card $100" && p === 92));
    assert.ok(!allPrices.some(([n]) => n === "300 UC" || n === "Free Bonus"));
    assert.ok(groups[0].offers[0].provenance?.price);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
